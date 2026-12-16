import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AssetsService } from '../../../shared/services/assets.service';
import { LoggerService } from '../../../shared/services/logger.service';
import { TokenStorageService } from '../../../shared/services/token-storage.service';
import type { FromTranscriptionWorker, ToTranscriptionWorker } from '../live-transcription/live-transcription.model';
import type { Room } from '../openvidu-components';
import { LiveTranscriptionService } from './live-transcription.service';

describe('LiveTranscriptionService', () => {
	let service: LiveTranscriptionService;
	let originalWorker: typeof Worker;
	let startMessage: Promise<ToTranscriptionWorker>;
	let messages: ToTranscriptionWorker[];

	/** Stands in for the transcription worker and hands over the first message the page sends it. */
	class FakeWorker {
		static receive: (message: ToTranscriptionWorker) => void;
		static says: (message: FromTranscriptionWorker) => void;
		onmessage: ((event: { data: FromTranscriptionWorker }) => void) | null = null;
		onerror = null;

		constructor() {
			FakeWorker.says = (data) => this.onmessage!({ data });
		}

		postMessage(message: ToTranscriptionWorker): void {
			messages.push(message);
			FakeWorker.receive(message);
		}

		terminate(): void {}
	}

	const roomWithoutMicrophone = {
		on: () => {},
		off: () => {},
		name: 'standup',
		localParticipant: { name: 'Alice Example', identity: 'alice', getTrackPublication: () => undefined }
	} as unknown as Room;

	beforeEach(() => {
		originalWorker = window.Worker;
		window.Worker = FakeWorker as unknown as typeof Worker;
		messages = [];
		startMessage = new Promise((resolve) => (FakeWorker.receive = resolve));

		TestBed.configureTestingModule({
			providers: [
				provideZonelessChangeDetection(),
				{ provide: LoggerService, useValue: { get: () => ({ d: () => {}, w: () => {}, e: () => {} }) } },
				{ provide: AssetsService, useValue: { resolve: (path: string) => path } },
				{ provide: TokenStorageService, useValue: { getAccessToken: () => 'the-token' } }
			]
		});
		service = TestBed.inject(LiveTranscriptionService);
	});

	afterEach(() => {
		service.stop();
		window.Worker = originalWorker;
	});

	it('has the model transcribe English instead of detecting the language of each utterance', async () => {
		service.start(roomWithoutMicrophone, () => {});

		expect(await startMessage).toEqual(jasmine.objectContaining({ type: 'start', language: 'en' }));
	});

	it('tells the model whose microphone it hears and what the others said, as context', async () => {
		service.start(roomWithoutMicrophone, () => {});

		expect(await startMessage).toEqual(jasmine.objectContaining({ speaker: 'Alice Example' }));

		service.heard('Bob', 'Do we need FilePond?');

		expect(messages.at(-1)).toEqual({ type: 'heard', speaker: 'Bob', text: 'Do we need FilePond?' });
	});

	it("sends every finished utterance to comeet for the meeting's transcript, and shows only those with words", async () => {
		const requests = spyOn(window, 'fetch').and.resolveTo(new Response('{}'));
		const shown: string[] = [];
		service.start(roomWithoutMicrophone, (caption) => shown.push(caption.text));
		await startMessage;

		FakeWorker.says({ type: 'text', segment: { segmentId: 'a-1', text: 'Did the', isFinal: false } });
		FakeWorker.says({
			type: 'text',
			segment: { segmentId: 'a-1', text: 'Did the fix land?', isFinal: true, startedAt: 1000, endedAt: 2500 }
		});
		FakeWorker.says({
			type: 'text',
			segment: { segmentId: 'a-2', text: '', isFinal: true, startedAt: 4000, endedAt: 4300 }
		});
		service.stop();

		expect(shown).toEqual(['Did the', 'Did the fix land?']);
		const [url, init] = requests.calls.mostRecent().args as [string, RequestInit];
		expect(url).toBe('/api/captions');
		expect(JSON.parse(init.body as string)).toEqual(
			jasmine.objectContaining({
				room: 'standup',
				captions: [
					{ id: 'a-1', trackId: '', startMs: 1000, endMs: 2500, text: 'Did the fix land?' },
					{ id: 'a-2', trackId: '', startMs: 4000, endMs: 4300, text: '' }
				]
			})
		);
	});
});
