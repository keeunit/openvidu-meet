import { DestroyRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { COMEET_PRESENCE_PATH, COMEET_PRESENCE_POLL_MS, ComeetPresenceService } from './comeet-presence.service';
import { TokenStorageService } from './token-storage.service';

class FakeDestroyRef {
	private callbacks: (() => void)[] = [];

	onDestroy(callback: () => void): () => void {
		this.callbacks.push(callback);
		return () => undefined;
	}

	destroy(): void {
		this.callbacks.forEach((callback) => callback());
	}
}

const ROOMS = { standup: [{ id: 'ana', name: 'Ana Alves', since: 1 }] };

const settle = async (): Promise<void> => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('ComeetPresenceService', () => {
	let service: ComeetPresenceService;
	let token: string | null;
	let fetchSpy: jasmine.Spy;

	const respond = (status: number, body: unknown = {}) =>
		fetchSpy.and.callFake(async () => ({ ok: status < 300, status, json: async () => body }) as Response);

	const watch = (): FakeDestroyRef => {
		const ref = new FakeDestroyRef();
		service.watch(ref as unknown as DestroyRef);
		return ref;
	};

	beforeEach(() => {
		token = 'meet-token';
		TestBed.configureTestingModule({
			providers: [{ provide: TokenStorageService, useValue: { getAccessToken: () => token } }]
		});
		service = TestBed.inject(ComeetPresenceService);
		fetchSpy = spyOn(window, 'fetch');
		respond(200, { rooms: ROOMS });
		jasmine.clock().install();
	});

	afterEach(() => jasmine.clock().uninstall());

	it('asks comeet with the Meet access token when the first component watches', async () => {
		watch();
		await settle();

		expect(fetchSpy).toHaveBeenCalledOnceWith(COMEET_PRESENCE_PATH, {
			headers: { Authorization: 'Bearer meet-token' },
			cache: 'no-store'
		});
		expect(service.rooms()).toEqual(ROOMS);
		expect(service.loaded()).toBeTrue();
	});

	it('asks again every poll interval and once for several watchers', async () => {
		watch();
		watch();
		await settle();
		jasmine.clock().tick(COMEET_PRESENCE_POLL_MS);
		await settle();

		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});

	it('stops asking when the last watcher is destroyed', async () => {
		const first = watch();
		const second = watch();
		await settle();
		first.destroy();
		jasmine.clock().tick(COMEET_PRESENCE_POLL_MS);
		await settle();

		expect(fetchSpy).toHaveBeenCalledTimes(2);

		second.destroy();
		jasmine.clock().tick(COMEET_PRESENCE_POLL_MS * 3);
		await settle();

		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});

	it('shows nothing, not an old state, when comeet fails', async () => {
		watch();
		await settle();
		respond(401);
		jasmine.clock().tick(COMEET_PRESENCE_POLL_MS);
		await settle();

		expect(service.rooms()).toEqual({});
		expect(service.loaded()).toBeFalse();

		fetchSpy.and.rejectWith(new TypeError('offline'));
		jasmine.clock().tick(COMEET_PRESENCE_POLL_MS);
		await settle();

		expect(service.loaded()).toBeFalse();
	});

	it('does not ask without a Meet login', async () => {
		token = null;
		watch();
		await settle();

		expect(fetchSpy).not.toHaveBeenCalled();
		expect(service.loaded()).toBeFalse();
	});
});
