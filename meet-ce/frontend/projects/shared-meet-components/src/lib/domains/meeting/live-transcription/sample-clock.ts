import { SAMPLE_RATE } from './log-mel';

/** How long an estimate is trusted: long enough to see audio arrive without delay, short enough to follow drift. */
const WINDOW_MS = 15_000;

/**
 * comeet: when the microphone's audio was recorded, from the moments it arrives. Audio arrives late whenever the
 * worker is busy transcribing, but never early, and its samples are evenly spaced: so the audio that arrived with the
 * least delay lately says when all of it was recorded.
 */
export class SampleClock {
	private heardMs = 0;
	private offset = Infinity;
	private previousOffset = Infinity;
	private windowStartedAt = 0;

	/** `samples` more (at 16 kHz) arrived at `now`: returns when the last of them was recorded (ms since the epoch). */
	advance(samples: number, now = Date.now()): number {
		this.heardMs += (samples * 1000) / SAMPLE_RATE;

		if (now - this.windowStartedAt > WINDOW_MS) {
			this.previousOffset = this.offset;
			this.offset = Infinity;
			this.windowStartedAt = now;
		}

		this.offset = Math.min(this.offset, now - this.heardMs);
		return Math.min(this.offset, this.previousOffset) + this.heardMs;
	}

	/** The audio stopped (the microphone was muted or switched): what comes next is not evenly spaced after it. */
	reset(): void {
		this.offset = this.previousOffset = Infinity;
		this.windowStartedAt = 0;
	}
}
