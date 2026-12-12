// comeet: what the live captions cost on this device, summed per reporting window for comeet's caption performance
// page (how fast each participant's machine transcribes, and whether a bigger model would fit).
import type { Transcription } from './cohere-transcriber';

/** What transcribing cost during one reporting window. */
export interface CaptionStatsWindow {
	windowMs: number;
	/** Transcriptions run: interim updates and final text. */
	runs: number;
	/** Audio transcribed, in s (an interim update counts the whole utterance so far). */
	audioSeconds: number;
	/** Time spent transcribing, in ms. */
	computeMs: number;
	encoderMs: number;
	decoderMs: number;
	tokens: number;
	/** The slowest transcription, in ms. */
	maxMs: number;
	/** Transcription time per audio time (real-time factor): of the median and of the 95th-percentile run. */
	p50Rtf: number;
	p95Rtf: number;
}

interface Run {
	audioSeconds: number;
	ms: number;
	encoderMs: number;
	decoderMs: number;
	tokens: number;
}

export class CaptionStats {
	private runs: Run[] = [];
	private since: number;

	constructor(private readonly now: () => number = () => performance.now()) {
		this.since = now();
	}

	/** Keeps what one transcription of `audioSeconds` of audio cost; it took `ms` in all. */
	add(audioSeconds: number, { encoderMs, decoderMs, tokens }: Transcription, ms: number): void {
		this.runs.push({ audioSeconds, ms, encoderMs, decoderMs, tokens });
	}

	/** The window since the last call (and starts the next one), or null when nothing was transcribed in it. */
	take(): CaptionStatsWindow | null {
		const now = this.now();
		const runs = this.runs;
		const windowMs = now - this.since;
		this.runs = [];
		this.since = now;

		if (!runs.length) return null;

		const sum = (key: keyof Run) => runs.reduce((total, run) => total + run[key], 0);
		const rtfs = runs.map((run) => run.ms / 1000 / Math.max(run.audioSeconds, 0.1)).sort((a, b) => a - b);
		const percentile = (p: number) => rtfs[Math.max(0, Math.ceil(p * rtfs.length) - 1)];
		return {
			windowMs,
			runs: runs.length,
			audioSeconds: sum('audioSeconds'),
			computeMs: sum('ms'),
			encoderMs: sum('encoderMs'),
			decoderMs: sum('decoderMs'),
			tokens: sum('tokens'),
			maxMs: Math.max(...runs.map((run) => run.ms)),
			p50Rtf: percentile(0.5),
			p95Rtf: percentile(0.95)
		};
	}
}
