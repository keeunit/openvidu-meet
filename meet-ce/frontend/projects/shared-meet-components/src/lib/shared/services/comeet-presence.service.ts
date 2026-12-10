import { DestroyRef, inject, Service, signal } from '@angular/core';
import { TokenStorageService } from './token-storage.service';

/** comeet: one person in a room right now, as comeet reports it. */
export interface ComeetRoomPerson {
	/** Meet user id (the LiveKit identity). */
	id: string;
	name: string;
	/** When they joined, in ms since the epoch. */
	since: number;
}

/** comeet: who is in which room (room id → people), served by comeet next to Meet on the same origin. */
export const COMEET_PRESENCE_PATH = '/api/presence';
export const COMEET_PRESENCE_POLL_MS = 10_000;

/**
 * comeet: who is in each room now, from comeet's `/api/presence` (comeet follows LiveKit's webhooks).
 *
 * Components call {@link watch} while they show presence: the service then asks comeet every
 * {@link COMEET_PRESENCE_POLL_MS} while the page is visible, and stops when the last of them is destroyed.
 * comeet checks the Meet access token sent as a bearer token.
 */
@Service()
export class ComeetPresenceService {
	private readonly tokens = inject(TokenStorageService);

	private readonly _rooms = signal<Record<string, ComeetRoomPerson[]>>({});
	private readonly _loaded = signal(false);
	/** Room id → people in it now. Rooms nobody is in are missing. */
	readonly rooms = this._rooms.asReadonly();
	/** Whether {@link rooms} comes from comeet (false before the first answer and after a failed one). */
	readonly loaded = this._loaded.asReadonly();

	private watchers = 0;
	private timer?: ReturnType<typeof setTimeout>;
	private run = 0;

	/** Keeps {@link rooms} current until `destroyRef` is destroyed. */
	watch(destroyRef: DestroyRef): void {
		if (++this.watchers === 1) {
			document.addEventListener('visibilitychange', this.onVisibilityChange);
			void this.refresh();
		}

		destroyRef.onDestroy(() => {
			if (--this.watchers > 0) return;

			this.run++;
			clearTimeout(this.timer);
			document.removeEventListener('visibilitychange', this.onVisibilityChange);
		});
	}

	/** Asks comeet now, then again every {@link COMEET_PRESENCE_POLL_MS} while anyone watches. */
	async refresh(): Promise<void> {
		const run = ++this.run;
		clearTimeout(this.timer);

		if (!this.watchers) return;

		if (document.visibilityState !== 'hidden') await this.load(run);

		if (run === this.run && this.watchers) {
			this.timer = setTimeout(() => void this.refresh(), COMEET_PRESENCE_POLL_MS);
		}
	}

	private readonly onVisibilityChange = (): void => {
		if (document.visibilityState === 'visible') void this.refresh();
	};

	private async load(run: number): Promise<void> {
		const token = this.tokens.getAccessToken();
		let rooms: Record<string, ComeetRoomPerson[]> | null = null;

		if (token) {
			try {
				const response = await fetch(COMEET_PRESENCE_PATH, {
					headers: { Authorization: `Bearer ${token}` },
					cache: 'no-store'
				});

				if (response.ok) rooms = ((await response.json()) as { rooms?: typeof rooms })?.rooms ?? {};
			} catch {
				// comeet not reachable: show nothing rather than an old state
			}
		}

		if (run !== this.run) return; // a newer refresh started meanwhile

		this._rooms.set(rooms ?? {});
		this._loaded.set(rooms !== null);
	}
}
