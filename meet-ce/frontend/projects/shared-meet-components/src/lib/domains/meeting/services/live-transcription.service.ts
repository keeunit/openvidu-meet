import { inject, Service, signal } from '@angular/core';
import type { ILogger } from '../../../shared/models/logger.model';
import { AssetsService } from '../../../shared/services/assets.service';
import { LoggerService } from '../../../shared/services/logger.service';
import { TokenStorageService } from '../../../shared/services/token-storage.service';
import { ComeetCaptionReport } from '../live-transcription/comeet-caption-report';
import { ComeetCaptionUpload } from '../live-transcription/comeet-caption-upload';
import type {
	FromTranscriptionWorker,
	LiveTranscriptionState,
	SegmentText,
	ToTranscriptionWorker
} from '../live-transcription/live-transcription.model';
import { LocalAudioTrack, Room, RoomEvent, Track, TrackEvent } from '../openvidu-components';

/**
 * Where the deployment serves the speech model (comeet: Caddy, from DATA_DIR/models, to signed-in users only), on the
 * origin of the Meet server rather than under its base path.
 */
const MODEL_PATH = '/meet-models/cohere-transcribe-2-nano-onnx-q4/';
const CAPTURE_PROCESSOR = 'comeet-caption-capture';
/**
 * Subtitles are always English: meetings in German need none, and a fixed language stops the model from hearing a short
 * utterance such as "Mhm." as another language.
 */
const SUBTITLE_LANGUAGE = 'en';
/** Samples per message to the worker (~43 ms at 48 kHz). */
const CAPTURE_CHUNK = 2048;

/**
 * Mixes the microphone to mono and posts it, in chunks, on the MessagePort it is given: straight to the worker, so the
 * audio never passes through the page's thread.
 */
const CAPTURE_WORKLET = `
class CaptionCapture extends AudioWorkletProcessor {
	constructor() {
		super();
		this.chunk = new Float32Array(${CAPTURE_CHUNK});
		this.length = 0;
		this.port.onmessage = ({ data }) => (this.target = data);
	}
	process(inputs) {
		const channels = inputs[0];
		if (!this.target || !channels || !channels.length) return true;
		for (let sample = 0; sample < channels[0].length; sample++) {
			let sum = 0;
			for (const channel of channels) sum += channel[sample];
			this.chunk[this.length++] = sum / channels.length;
			if (this.length === this.chunk.length) {
				this.target.postMessage(this.chunk, [this.chunk.buffer]);
				this.chunk = new Float32Array(${CAPTURE_CHUNK});
				this.length = 0;
			}
		}
		return true;
	}
}
registerProcessor('${CAPTURE_PROCESSOR}', CaptionCapture);
`;

/** A piece of the local participant's captions, with the microphone track it was heard on. */
export interface OwnCaption extends SegmentText {
	trackId: string;
}

const MICROPHONE_EVENTS = [
	RoomEvent.LocalTrackPublished,
	RoomEvent.LocalTrackUnpublished,
	RoomEvent.TrackMuted,
	RoomEvent.TrackUnmuted
] as const;
const TRACK_EVENTS = [TrackEvent.TrackProcessorUpdate, TrackEvent.Restarted] as const;

/**
 * comeet: transcribes the local microphone in the browser (Cohere Transcribe 2 Nano in a Web Worker, on WebGPU or
 * else WebAssembly), for the live captions and, sent to comeet, for the meeting's transcript. It follows the microphone track LiveKit sends, after noise suppression,
 * through mutes, device switches and processor changes. Nothing is downloaded until {@link start} is called.
 */
@Service()
export class LiveTranscriptionService {
	private readonly log: ILogger = inject(LoggerService).get('LiveTranscriptionService');
	private readonly assets = inject(AssetsService);
	private readonly tokens = inject(TokenStorageService);

	private readonly _state = signal<LiveTranscriptionState>({ phase: 'off' });
	/** What the transcription is doing, for the subtitle generation status in the settings. */
	readonly state = this._state.asReadonly();

	private readonly _microphoneOn = signal(false);
	/** Whether the microphone is on, so there is something to transcribe. */
	readonly microphoneOn = this._microphoneOn.asReadonly();

	private room?: Room;
	private onCaption?: (caption: OwnCaption) => void;
	private context?: AudioContext;
	private node?: AudioWorkletNode;
	private worker?: Worker;
	private report?: ComeetCaptionReport;
	private upload?: ComeetCaptionUpload;
	private source?: MediaStreamAudioSourceNode;
	private capturedTrack?: MediaStreamTrack;
	private watchedTrack?: LocalAudioTrack;
	private trackId = '';

	/**
	 * Starts transcribing the local microphone; `onCaption` receives its interim and final text. The browser lets the
	 * audio capture run without a click of its own, since joining the meeting was one.
	 */
	start(room: Room, onCaption: (caption: OwnCaption) => void): void {
		if (this.room) return;

		if (
			typeof Worker === 'undefined' ||
			typeof AudioWorkletNode === 'undefined' ||
			typeof WebAssembly === 'undefined'
		) {
			this._state.set({ phase: 'unsupported' });
			return;
		}

		this.room = room;
		this.onCaption = onCaption;
		this.report = new ComeetCaptionReport(room.name, () => this.tokens.getAccessToken());
		this.upload = new ComeetCaptionUpload(room.name, () => this.tokens.getAccessToken());
		this.context = new AudioContext();
		void this.context.resume();
		this._state.set({ phase: 'downloading', loadedBytes: 0, totalBytes: 0 });
		this.startCapture(this.context).catch((error) => this.fail(error));
	}

	/** Another participant finished saying `text`: context for transcribing what this one says next. */
	heard(speaker: string, text: string): void {
		this.worker?.postMessage({ type: 'heard', speaker, text } satisfies ToTranscriptionWorker);
	}

	/** Stops transcribing and frees the model (the downloaded files stay in Cache Storage for next time). */
	stop(): void {
		this.teardown();
		this._state.set({ phase: 'off' });
	}

	private async startCapture(context: AudioContext): Promise<void> {
		const workletUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));

		try {
			await context.audioWorklet.addModule(workletUrl);
		} finally {
			URL.revokeObjectURL(workletUrl);
		}

		if (context !== this.context) return; // stopped meanwhile

		const node = new AudioWorkletNode(context, CAPTURE_PROCESSOR);
		// It outputs silence; connected so the browser keeps the graph running.
		node.connect(context.destination);
		const audio = new MessageChannel();
		node.port.postMessage(audio.port1, [audio.port1]);
		const worker = new Worker(new URL('../live-transcription/live-transcription.worker', import.meta.url), {
			type: 'module',
			name: 'comeet-live-captions'
		});
		worker.onmessage = ({ data }: MessageEvent<FromTranscriptionWorker>) => this.onWorkerMessage(data);
		worker.onerror = (event) => this.fail(event.message || 'the live captions worker did not start');
		const start: ToTranscriptionWorker = {
			type: 'start',
			sources: {
				modelUrl: new URL(MODEL_PATH, this.absolute('/')).href,
				assetsUrl: this.absolute('assets/transcription/'),
				runtimeUrl: this.absolute('assets/onnxruntime-web/'),
				modelHeaders: this.modelHeaders()
			},
			language: SUBTITLE_LANGUAGE,
			speaker: this.room!.localParticipant.name || this.room!.localParticipant.identity,
			audio: audio.port2,
			sampleRate: context.sampleRate
		};
		worker.postMessage(start, [audio.port2]);
		this.node = node;
		this.worker = worker;

		MICROPHONE_EVENTS.forEach((event) => this.room!.on(event, this.connectMicrophone));
		this.connectMicrophone();
	}

	private onWorkerMessage(message: FromTranscriptionWorker): void {
		switch (message.type) {
			case 'progress': {
				const { loadedBytes, totalBytes } = message;
				this._state.set(
					totalBytes > 0 && loadedBytes >= totalBytes
						? { phase: 'loading' }
						: { phase: 'downloading', loadedBytes, totalBytes }
				);
				break;
			}

			case 'ready':
				this.log.d(`Live captions run on ${message.device}`, message.setup);
				this._state.set({ phase: 'running', device: message.device });
				this.report?.ready(message.setup);
				break;
			case 'stats':
				this.report?.send(message.window);
				break;
			case 'text':
				this.upload?.add(message.segment, this.trackId);

				// An utterance without words is only reported to comeet.
				if (message.segment.text) this.onCaption?.({ ...message.segment, trackId: this.trackId });

				break;
			case 'error':
				this.fail(message.message);
				break;
		}
	}

	/** Follows the microphone track LiveKit sends: captured while it is on, released while it is muted or gone. */
	private readonly connectMicrophone = (): void => {
		if (!this.room || !this.context || !this.node) return;

		const publication = this.room.localParticipant.getTrackPublication(Track.Source.Microphone);
		const track = publication?.track as LocalAudioTrack | undefined;
		this.watchTrack(track);
		const mediaTrack = publication && !publication.isMuted ? track?.mediaStreamTrack : undefined;
		const liveTrack = mediaTrack?.readyState === 'live' ? mediaTrack : undefined;
		this._microphoneOn.set(!!liveTrack);

		if (liveTrack === this.capturedTrack) return;

		this.source?.disconnect();
		this.source = undefined;

		if (this.capturedTrack) this.worker?.postMessage({ type: 'flush' } satisfies ToTranscriptionWorker);

		this.capturedTrack = liveTrack;

		if (!liveTrack) return;

		this.trackId = publication!.trackSid;
		this.source = this.context.createMediaStreamSource(new MediaStream([liveTrack]));
		this.source.connect(this.node);
	};

	/** Noise suppression being switched swaps the track LiveKit sends, and a device switch restarts it. */
	private watchTrack(track: LocalAudioTrack | undefined): void {
		if (track === this.watchedTrack) return;

		TRACK_EVENTS.forEach((event) => this.watchedTrack?.off(event, this.connectMicrophone));
		this.watchedTrack = track;
		TRACK_EVENTS.forEach((event) => track?.on(event, this.connectMicrophone));
	}

	private fail(error: unknown): void {
		this.log.e('Live captions of the local microphone stopped:', error);
		this.teardown();
		this._state.set({ phase: 'failed' });
	}

	private teardown(): void {
		MICROPHONE_EVENTS.forEach((event) => this.room?.off(event, this.connectMicrophone));
		this.watchTrack(undefined);
		this.source?.disconnect();
		this.node?.port.close();
		this.node?.disconnect();
		void this.context?.close().catch(() => {});
		this.worker?.terminate();
		this.report?.stop();
		this.upload?.stop();
		this.room = this.onCaption = this.context = this.node = this.worker = this.report = this.upload = undefined;
		this.source = this.capturedTrack = undefined;
		this._microphoneOn.set(false);
	}

	/** comeet serves the model only with the signed-in user's Meet access token. */
	private modelHeaders(): Record<string, string> {
		const token = this.tokens.getAccessToken();
		return token ? { Authorization: `Bearer ${token}` } : {};
	}

	private absolute(path: string): string {
		return new URL(this.assets.resolve(path), location.href).href;
	}
}
