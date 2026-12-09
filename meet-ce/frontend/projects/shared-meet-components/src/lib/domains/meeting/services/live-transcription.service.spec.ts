import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AssetsService } from '../../../shared/services/assets.service';
import { LoggerService } from '../../../shared/services/logger.service';
import type { ToTranscriptionWorker } from '../live-transcription/live-transcription.model';
import type { Room } from '../openvidu-components';
import { LiveTranscriptionService } from './live-transcription.service';

describe('LiveTranscriptionService', () => {
	let service: LiveTranscriptionService;
	let originalWorker: typeof Worker;
	let startMessage: Promise<ToTranscriptionWorker>;

	/** Stands in for the transcription worker and hands over the first message the page sends it. */
	class FakeWorker {
		static receive: (message: ToTranscriptionWorker) => void;
		onmessage = null;
		onerror = null;

		postMessage(message: ToTranscriptionWorker): void {
			FakeWorker.receive(message);
		}

		terminate(): void {}
	}

	const roomWithoutMicrophone = {
		on: () => {},
		off: () => {},
		localParticipant: { getTrackPublication: () => undefined }
	} as unknown as Room;

	beforeEach(() => {
		originalWorker = window.Worker;
		window.Worker = FakeWorker as unknown as typeof Worker;
		startMessage = new Promise((resolve) => (FakeWorker.receive = resolve));

		TestBed.configureTestingModule({
			providers: [
				provideZonelessChangeDetection(),
				{ provide: LoggerService, useValue: { get: () => ({ d: () => {}, w: () => {}, e: () => {} }) } },
				{ provide: AssetsService, useValue: { resolve: (path: string) => path } }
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
});
