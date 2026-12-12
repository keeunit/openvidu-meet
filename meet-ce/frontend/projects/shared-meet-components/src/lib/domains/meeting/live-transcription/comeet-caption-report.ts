import type { CaptionStatsWindow } from './caption-stats';
import type { TranscriberSetup } from './cohere-transcriber';

/** comeet's endpoint for the live captions' performance, on the origin of the Meet server. */
export const COMEET_CAPTION_STATS_PATH = '/api/caption-stats';

type PressureState = 'nominal' | 'fair' | 'serious' | 'critical';
type PressureObserverClass = new (callback: (records: { state: PressureState }[]) => void) => {
	observe(source: 'cpu', options?: { sampleInterval?: number }): Promise<void>;
	disconnect(): void;
};

const noPressure = (): Record<PressureState, number> => ({ nominal: 0, fair: 0, serious: 0, critical: 0 });

/**
 * comeet: reports what the live captions cost on this machine to comeet, once a minute while something is
 * transcribed: the transcription speed (from the worker), how the model runs here, and how loaded the whole
 * processor was (Compute Pressure API, only in Chromium browsers). No audio and no text.
 */
export class ComeetCaptionReport {
	private setup?: TranscriberSetup;
	private readonly observer?: InstanceType<PressureObserverClass>;
	/** Time (ms) the processor spent in each pressure state since the last report. */
	private pressure = noPressure();
	private state?: PressureState;
	private stateSince = 0;

	constructor(
		private readonly room: string,
		private readonly accessToken: () => string | null
	) {
		const Observer = (globalThis as { PressureObserver?: PressureObserverClass }).PressureObserver;

		if (!Observer) return;

		this.observer = new Observer((records) => records.forEach(({ state }) => this.pressureIs(state)));
		this.observer.observe('cpu', { sampleInterval: 2000 }).catch(() => this.observer?.disconnect());
	}

	ready(setup: TranscriberSetup): void {
		this.setup = setup;
	}

	send(window: CaptionStatsWindow): void {
		const token = this.accessToken();

		if (!token || !this.setup) return;

		this.pressureIs(this.state);
		const pressure = this.state ? this.pressure : null;
		this.pressure = noPressure();
		const body = {
			room: this.room,
			setup: this.setup,
			window,
			pressure,
			client: {
				cores: navigator.hardwareConcurrency,
				memoryGb: (navigator as { deviceMemory?: number }).deviceMemory ?? null,
				userAgent: navigator.userAgent
			}
		};
		fetch(COMEET_CAPTION_STATS_PATH, {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
			keepalive: true
		}).catch(() => {});
	}

	stop(): void {
		this.observer?.disconnect();
	}

	private pressureIs(state: PressureState | undefined): void {
		const now = performance.now();

		if (this.state) this.pressure[this.state] += now - this.stateSince;

		this.state = state;
		this.stateSince = now;
	}
}
