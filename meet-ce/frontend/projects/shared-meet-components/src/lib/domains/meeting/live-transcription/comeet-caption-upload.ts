import type { SegmentText } from './utterance-segmenter';

/** comeet's endpoint for what the live captions heard, on the origin of the Meet server. */
export const COMEET_CAPTIONS_PATH = '/api/captions';

const SEND_EVERY_MS = 5000;
const MAX_PER_REQUEST = 200;
/** Utterances kept while comeet can't be reached; beyond it the oldest are given up (comeet transcribes them). */
const MAX_WAITING = 5000;

interface UploadedCaption {
	id: string;
	trackId: string;
	startMs: number;
	endMs: number;
	text: string;
}

/**
 * comeet: sends every utterance the live captions finished to comeet, which builds the meeting's transcript from
 * them: its text (empty when the model heard no words) and when it was spoken. Sent every few seconds, again after a
 * failed request, and once more when the captions stop or the page goes away.
 */
export class ComeetCaptionUpload {
	private waiting: UploadedCaption[] = [];
	private sending = false;
	private readonly timer = setInterval(() => void this.send(), SEND_EVERY_MS);
	private readonly onPageHide = () => void this.send();

	constructor(
		private readonly room: string,
		private readonly accessToken: () => string | null,
		private readonly request: typeof fetch = (url, init) => fetch(url, init)
	) {
		addEventListener('pagehide', this.onPageHide);
	}

	add({ segmentId, text, startedAt, endedAt }: SegmentText, trackId: string): void {
		if (startedAt === undefined || endedAt === undefined) return;

		this.waiting.push({ id: segmentId, trackId, startMs: Math.round(startedAt), endMs: Math.round(endedAt), text });
		this.waiting.splice(0, this.waiting.length - MAX_WAITING);
	}

	/** Sends what is left; a request made here outlives the page. */
	stop(): void {
		clearInterval(this.timer);
		removeEventListener('pagehide', this.onPageHide);
		void this.send();
	}

	private async send(): Promise<void> {
		const token = this.accessToken();

		if (this.sending || !this.waiting.length || !token) return;

		this.sending = true;
		const captions = this.waiting.splice(0, MAX_PER_REQUEST);

		try {
			const response = await this.request(COMEET_CAPTIONS_PATH, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				// comeet corrects this browser's clock by when it says it sent them.
				body: JSON.stringify({ room: this.room, sentMs: Date.now(), captions }),
				keepalive: true
			});

			if (!response.ok) throw new Error(`comeet answered ${response.status}`);
		} catch {
			this.waiting.unshift(...captions);
		} finally {
			this.sending = false;
		}
	}
}
