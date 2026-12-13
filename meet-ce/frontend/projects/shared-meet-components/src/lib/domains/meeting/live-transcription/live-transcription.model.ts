import type { CaptionStatsWindow } from './caption-stats';
import type { TranscriberSetup, TranscriberSources } from './cohere-transcriber';
import type { TranscriptionDevice } from './model-store';
import type { SegmentText } from './utterance-segmenter';

export type { TranscriptionDevice } from './model-store';
export type { SegmentText } from './utterance-segmenter';

/**
 * comeet: what the transcription of the local microphone is doing, for the subtitle generation status in the settings.
 * - `downloading`: the model is being fetched (from the server, or read back from Cache Storage)
 * - `loading`: the model is being started on the device
 * - `running`: utterances are transcribed; `device` says whether on the GPU or on the processor
 * - `unsupported`: this browser can't run it (no Web Workers, WebAssembly or AudioWorklet)
 * - `failed`: it could not start or it stopped with an error
 */
export type LiveTranscriptionState =
	| { phase: 'off' }
	| { phase: 'downloading'; loadedBytes: number; totalBytes: number }
	| { phase: 'loading' }
	| { phase: 'running'; device: TranscriptionDevice }
	| { phase: 'unsupported' }
	| { phase: 'failed' };

/** What the page sends the transcription worker. */
export type ToTranscriptionWorker =
	/**
	 * Starts the model, transcribing `language`; the microphone's audio (at `sampleRate`) arrives on `audio` from the
	 * capture worklet. `speaker` is the display name of the participant whose microphone it is.
	 */
	| {
			type: 'start';
			sources: TranscriberSources;
			language: string;
			speaker: string;
			audio: MessagePort;
			sampleRate: number;
	  }
	/** Another participant finished saying `text`: the model reads it as context for what is said next. */
	| { type: 'heard'; speaker: string; text: string }
	/** The microphone was muted or switched: end the utterance being spoken now. */
	| { type: 'flush' };

/** What the transcription worker sends the page. */
export type FromTranscriptionWorker =
	/** Model bytes downloaded so far: once all are here, the model is being started. */
	| { type: 'progress'; loadedBytes: number; totalBytes: number }
	| { type: 'ready'; device: TranscriptionDevice; setup: TranscriberSetup }
	| { type: 'text'; segment: SegmentText }
	/** What transcribing cost since the last report (sent only when something was transcribed). */
	| { type: 'stats'; window: CaptionStatsWindow }
	| { type: 'error'; message: string };
