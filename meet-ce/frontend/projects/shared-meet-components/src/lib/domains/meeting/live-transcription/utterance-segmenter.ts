// comeet: adapted from rjwittams/earshot (Apache-2.0), src/live.ts (itself modelled on simonw/cohere-transcribe-ui's
// live mode), reduced to what captions need: no recording, no word timings, no media playback.
//
// An energy VAD splits the microphone into utterances. The open utterance is transcribed again as it grows (interim
// text) and committed after 1 s of silence, or split at its quietest moment when it gets too long. Interim updates
// are budgeted by time: after each one the next waits until they have used at most `partialDuty` of the time since,
// so a long utterance or a slow device gets fewer interim updates instead of a backlog. Committed utterances always
// go first.
//
// Every committed utterance is reported with when it was spoken, also when the model heard no words in it: comeet
// builds the meeting's transcript from them and needs to know which stretches of the recording were listened to.
import { SAMPLE_RATE } from './log-mel';

/** How eagerly the segmenter transcribes, chosen by where the model runs. */
export interface SegmenterProfile {
	/** An utterance is split once it is this long (s); long ones make every interim update more expensive. */
	maxUtteranceSeconds: number;
	/** New audio (s) an open utterance needs before it is transcribed again. */
	partialEverySeconds: number;
	/** The share of the time interim updates may keep the model busy. */
	partialDuty: number;
}

/** On WebGPU: interim text about three times a second, utterances up to 20 s. */
export const GPU_PROFILE: SegmenterProfile = { maxUtteranceSeconds: 20, partialEverySeconds: 0.3, partialDuty: 0.5 };
/**
 * On the CPU (WebAssembly): every transcription competes with the call itself for the processor, and its cost grows
 * with the utterance's length, so utterances are cut shorter and interim text is updated far less often.
 */
export const CPU_PROFILE: SegmenterProfile = { maxUtteranceSeconds: 10, partialEverySeconds: 1, partialDuty: 0.25 };

/** A piece of caption: interim text of the utterance being spoken, or the final text of a finished one. */
export interface SegmentText {
	/** Stays the same from the first interim text of an utterance to its final text. */
	segmentId: string;
	text: string;
	isFinal: boolean;
	/** Final text only: when the utterance's audio started and when its last speech ended (ms since the epoch). */
	startedAt?: number;
	endedAt?: number;
}

/** The model's side: the text of a stretch of 16 kHz audio. */
export type TranscribeFn = (audio: Float32Array) => Promise<string>;

interface OpenUtterance {
	id: string;
	frames: Float32Array[];
	speechFrames: number;
	silentFrames: number;
	startedAt: number;
	endedAt: number;
	/** The utterance's length (samples) when it was last transcribed. */
	lengthAtLastPartial: number;
}

interface QueuedUtterance {
	id: string;
	audio: Float32Array;
	startedAt: number;
	endedAt: number;
	/** The utterance continues a sentence that a forced split cut. */
	continuing: boolean;
	forced: boolean;
}

/** 30 ms at 16 kHz. */
const FRAME = 480;
const FRAME_MS = 30;
const MS_PER_SAMPLE = 1000 / SAMPLE_RATE;
/** About 0.5 s kept from before the speech started. */
const PREROLL_FRAMES = 17;
const END_SILENCE_FRAMES = Math.round(1.0 / 0.03);
const MIN_SPEECH_FRAMES = Math.ceil(0.25 / 0.03);
/** Look for a quiet split point between 5 s and 2 s before the end of an over-long utterance. */
const SPLIT_SEARCH = [5 * SAMPLE_RATE, 2 * SAMPLE_RATE];
const SPLIT_WINDOW = 1600;
const NOISE_HISTORY = 100;
/** Absolute floor; mostly the adaptive 3x-noise threshold decides. */
const MIN_SPEECH_RMS = 0.002;

const concat = (parts: readonly Float32Array[]): Float32Array => {
	const out = new Float32Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;

	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}

	return out;
};

const rms = (samples: Float32Array, from = 0, to = samples.length): number => {
	let sum = 0;

	for (let index = from; index < to; index++) sum += samples[index] * samples[index];

	return Math.sqrt(sum / Math.max(1, to - from));
};

const endsSentence = (text: string) => /[.!?。！？]["'”’)\]]*$/.test(text.trim());
const decapitalize = (text: string) =>
	text.replace(/^(\P{L}*)(\p{Lu})(\p{Ll})/u, (_, prefix: string, first: string, second: string) => {
		return prefix + first.toLowerCase() + second;
	});

export class UtteranceSegmenter {
	private carry = new Float32Array(0);
	private preroll: Float32Array[] = [];
	private noise: number[] = [];
	private utterance: OpenUtterance | null = null;
	private readonly queue: QueuedUtterance[] = [];
	private busy = false;
	private continuing = false;
	private nextPartialAt = 0;
	private lastId = 0;

	constructor(
		private readonly transcribe: TranscribeFn,
		private readonly profile: SegmenterProfile,
		private readonly onText: (text: SegmentText) => void,
		private readonly onError: (error: unknown) => void,
		private readonly idPrefix = `${Date.now().toString(36)}-`
	) {}

	/** Feeds 16 kHz mono audio; `endsAt` is when its last sample was recorded (ms since the epoch). */
	ingest(pcm: Float32Array, endsAt = Date.now()): void {
		const data = concat([this.carry, pcm]);
		let offset = 0;

		for (; offset + FRAME <= data.length; offset += FRAME) {
			this.frame(data.slice(offset, offset + FRAME), endsAt - (data.length - offset - FRAME) * MS_PER_SAMPLE);
		}

		this.carry = data.slice(offset);

		if (this.utterance && this.utteranceLength() >= this.profile.maxUtteranceSeconds * SAMPLE_RATE) {
			this.forceSplit();
		}

		void this.pump();
	}

	/** Ends the utterance being spoken now (the microphone was muted or switched). */
	flush(): void {
		this.carry = new Float32Array(0);
		this.endUtterance();
		void this.pump();
	}

	private frame(frame: Float32Array, endsAt: number): void {
		const energy = rms(frame);
		this.noise.push(energy);

		if (this.noise.length > NOISE_HISTORY) this.noise.shift();

		const noiseFloor = [...this.noise].sort((a, b) => a - b)[Math.floor(this.noise.length * 0.1)];
		const isSpeech = energy > Math.max(MIN_SPEECH_RMS, 3 * noiseFloor);

		if (!this.utterance) {
			if (isSpeech) {
				this.utterance = {
					id: this.nextId(),
					frames: [...this.preroll, frame],
					speechFrames: 1,
					silentFrames: 0,
					startedAt: endsAt - (this.preroll.length + 1) * FRAME_MS,
					endedAt: endsAt,
					lengthAtLastPartial: 0
				};
				this.preroll = [];
			} else {
				this.preroll.push(frame);

				if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
			}

			return;
		}

		this.utterance.frames.push(frame);

		if (isSpeech) {
			this.utterance.speechFrames++;
			this.utterance.silentFrames = 0;
			this.utterance.endedAt = endsAt;
		} else if (++this.utterance.silentFrames >= END_SILENCE_FRAMES) {
			this.endUtterance();
		}
	}

	private utteranceLength(): number {
		return this.utterance!.frames.length * FRAME;
	}

	private nextId(): string {
		return `${this.idPrefix}${++this.lastId}`;
	}

	private endUtterance(): void {
		const utterance = this.utterance;

		if (!utterance) return;

		this.utterance = null;

		if (utterance.speechFrames >= MIN_SPEECH_FRAMES) {
			this.queue.push({
				id: utterance.id,
				audio: concat(utterance.frames),
				startedAt: utterance.startedAt,
				endedAt: utterance.endedAt,
				continuing: this.continuing,
				forced: false
			});
		}
	}

	/** An over-long utterance: commit it up to its quietest 0.1 s in the 5 s to 2 s before its end. */
	private forceSplit(): void {
		const utterance = this.utterance!;
		const audio = concat(utterance.frames);
		let quietest = Infinity;
		let split = audio.length - SPLIT_SEARCH[1];

		for (let at = audio.length - SPLIT_SEARCH[0]; at + SPLIT_WINDOW <= audio.length - SPLIT_SEARCH[1]; at += 160) {
			const energy = rms(audio, at, at + SPLIT_WINDOW);

			if (energy < quietest) {
				quietest = energy;
				split = at + SPLIT_WINDOW / 2;
			}
		}

		split = Math.floor(split / FRAME) * FRAME;
		const splitAt = utterance.startedAt + split * MS_PER_SAMPLE;
		this.queue.push({
			id: utterance.id,
			audio: audio.slice(0, split),
			startedAt: utterance.startedAt,
			endedAt: splitAt,
			continuing: this.continuing,
			forced: true
		});
		const rest = utterance.frames.slice(split / FRAME);
		this.utterance = {
			id: this.nextId(),
			frames: rest,
			speechFrames: rest.length,
			silentFrames: 0,
			startedAt: splitAt,
			endedAt: Math.max(splitAt, utterance.endedAt),
			lengthAtLastPartial: 0
		};
	}

	private async pump(): Promise<void> {
		if (this.busy) return;

		this.busy = true;

		try {
			for (;;) {
				const queued = this.queue.shift();

				if (queued) {
					await this.commit(queued);
				} else if (this.partialIsDue()) {
					await this.transcribePartial(this.utterance!);
				} else {
					break;
				}
			}
		} catch (error) {
			this.onError(error);
		} finally {
			this.busy = false;
		}
	}

	private partialIsDue(): boolean {
		const utterance = this.utterance;
		return (
			!!utterance &&
			utterance.speechFrames >= MIN_SPEECH_FRAMES &&
			this.utteranceLength() - utterance.lengthAtLastPartial >= this.profile.partialEverySeconds * SAMPLE_RATE &&
			performance.now() >= this.nextPartialAt
		);
	}

	private async transcribePartial(utterance: OpenUtterance): Promise<void> {
		utterance.lengthAtLastPartial = this.utteranceLength();
		const started = performance.now();
		const text = await this.transcribe(concat(utterance.frames));
		const busyMs = performance.now() - started;
		// The pause that keeps interim updates within their share of the time.
		this.nextPartialAt = performance.now() + (busyMs * (1 - this.profile.partialDuty)) / this.profile.partialDuty;

		// Only while it is still being spoken: once it ended, its final text is on the way.
		if (this.utterance === utterance && text) {
			this.onText({
				segmentId: utterance.id,
				text: this.continuing ? decapitalize(text) : text,
				isFinal: false
			});
		}
	}

	private async commit(utterance: QueuedUtterance): Promise<void> {
		const text = await this.transcribe(utterance.audio);
		this.onText({
			segmentId: utterance.id,
			text: utterance.continuing ? decapitalize(text) : text,
			isFinal: true,
			startedAt: utterance.startedAt,
			endedAt: utterance.endedAt
		});

		if (text) this.continuing = utterance.forced && !endsSentence(text);
	}
}
