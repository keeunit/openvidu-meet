import { provideZonelessChangeDetection, signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoggerService } from '../../../shared/services/logger.service';
import type { LiveTranscriptionState } from '../live-transcription/live-transcription.model';
import { TRANSCRIPT_PANEL, type CaptionsSignalPayload } from '../models/captions.model';
import {
	ComeetStorageService,
	PanelService,
	PanelType,
	ParticipantService,
	RoomEvent,
	type Room,
	type TextStreamReader
} from '../openvidu-components';
import { LiveTranscriptionService, type OwnCaption } from './live-transcription.service';
import { MeetingCaptionsService } from './meeting-captions.service';

class LoggerServiceStub {
	get() {
		return { d: () => {}, w: () => {}, e: () => {} };
	}
}

type TextHandler = (reader: TextStreamReader, sender: { identity: string }) => Promise<void>;

interface ParticipantStub {
	identity: string;
	name: string;
	colorProfile: string;
	isScreenShareEnabled?: boolean;
}

const ALICE: ParticipantStub = { identity: 'alice', name: 'Alice', colorProfile: 'rgb(0, 0, 255)' };
const BOB: ParticipantStub = { identity: 'bob', name: 'Bob', colorProfile: 'rgb(255, 0, 0)' };
const CAROL: ParticipantStub = { identity: 'carol', name: 'Carol', colorProfile: 'rgb(0, 255, 0)' };
const REMOTE_PARTICIPANTS = [BOB, CAROL];

describe('MeetingCaptionsService', () => {
	let service: MeetingCaptionsService;
	let room: jasmine.SpyObj<Room>;
	let handlers: Map<string, TextHandler>;
	let roomListeners: Map<string, (participant: { identity: string }) => void>;
	let sendText: jasmine.Spy;
	let transcription: { start: jasmine.Spy; stop: jasmine.Spy; heard: jasmine.Spy };
	let ownCaption: ((caption: OwnCaption) => void) | undefined;
	let storedGeneration: boolean;
	let setSubtitleGeneration: jasmine.Spy;
	let storedShowSubtitles: boolean;
	let setShowSubtitles: jasmine.Spy;
	let localParticipant: WritableSignal<ParticipantStub>;
	let remoteParticipants: WritableSignal<ParticipantStub[]>;
	let panelService: PanelService;

	const transcribe = (text: string, { final = true, trackId = 'TR_bob', identity = BOB.identity } = {}) =>
		handlers.get('lk.transcription')!(
			{
				readAll: async () => text,
				info: { attributes: { 'lk.transcription_final': String(final), 'lk.transcribed_track_id': trackId } }
			} as unknown as TextStreamReader,
			{ identity }
		);

	/** A remote participant shows or hides subtitles, or (`askWhoReads`) has just joined. */
	const announce = (identity: string, reading: boolean, askWhoReads?: boolean) =>
		handlers.get('captions')!(
			{
				readAll: async () => JSON.stringify({ reading, askWhoReads } satisfies CaptionsSignalPayload)
			} as unknown as TextStreamReader,
			{ identity }
		);

	const speak = (text: string, isFinal = false) =>
		ownCaption!({ text, isFinal, segmentId: 'seg-1', trackId: 'TR_alice' });

	/** Lets the queued caption sends run. */
	const flushSends = () => new Promise((resolve) => setTimeout(resolve));

	const captionSends = () => sendText.calls.allArgs().filter(([, options]) => options.topic === 'lk.transcription');

	const captionsSignals = () => sendText.calls.allArgs().filter(([, options]) => options.topic === 'captions');

	const texts = () => service.captions().map((caption) => caption.text);

	const transcriptLines = () =>
		service.transcript().map(({ participantName, text, isFinal }) => ({ participantName, text, isFinal }));

	/** Opens or closes the transcript panel and lets the service react to it. */
	const toggleTranscriptPanel = async () => {
		panelService.togglePanel(TRANSCRIPT_PANEL);
		TestBed.tick();
		await flushSends();
	};

	beforeEach(async () => {
		handlers = new Map();
		roomListeners = new Map();
		room = jasmine.createSpyObj<Room>('Room', [
			'registerTextStreamHandler',
			'unregisterTextStreamHandler',
			'on',
			'off'
		]);
		room.registerTextStreamHandler.and.callFake((topic, callback) => {
			handlers.set(topic, callback as TextHandler);
		});
		room.unregisterTextStreamHandler.and.callFake((topic) => {
			handlers.delete(topic);
		});
		room.on.and.callFake((event, listener) => {
			roomListeners.set(event, listener as (participant: { identity: string }) => void);
			return room;
		});

		ownCaption = undefined;
		transcription = {
			start: jasmine.createSpy('start').and.callFake((_room, onCaption) => (ownCaption = onCaption)),
			stop: jasmine.createSpy('stop'),
			heard: jasmine.createSpy('heard')
		};
		sendText = jasmine.createSpy('sendText').and.resolveTo();
		storedGeneration = true;
		setSubtitleGeneration = jasmine.createSpy('setSubtitleGeneration');
		storedShowSubtitles = false;
		setShowSubtitles = jasmine.createSpy('setShowSubtitles');
		localParticipant = signal(ALICE);
		remoteParticipants = signal(REMOTE_PARTICIPANTS);

		TestBed.configureTestingModule({
			providers: [
				provideZonelessChangeDetection(),
				MeetingCaptionsService,
				{ provide: LoggerService, useClass: LoggerServiceStub },
				{
					provide: LiveTranscriptionService,
					useValue: {
						...transcription,
						state: signal<LiveTranscriptionState>({ phase: 'off' }),
						microphoneOn: signal(false)
					}
				},
				{
					provide: ComeetStorageService,
					useValue: {
						getSubtitleGeneration: () => storedGeneration,
						setSubtitleGeneration,
						getShowSubtitles: () => storedShowSubtitles,
						setShowSubtitles
					}
				},
				{
					provide: ParticipantService,
					useValue: {
						localParticipant,
						remoteParticipants,
						sendText,
						getParticipantByIdentity: (identity: string) =>
							[ALICE, ...REMOTE_PARTICIPANTS].find((participant) => participant.identity === identity),
						getRemoteParticipantByIdentity: (identity: string) =>
							REMOTE_PARTICIPANTS.find((participant) => participant.identity === identity)
					}
				}
			]
		});

		service = TestBed.inject(MeetingCaptionsService);
		panelService = TestBed.inject(PanelService);
		service.initialize(room);
	});

	afterEach(() => service.destroy());

	it('transcribes the local microphone and tells the others it shows subtitles when turned on', async () => {
		await service.enable();

		expect(transcription.start).toHaveBeenCalledOnceWith(room, jasmine.any(Function));
		expect(room.registerTextStreamHandler).toHaveBeenCalledWith('lk.transcription', jasmine.any(Function));
		expect(sendText).toHaveBeenCalledWith(JSON.stringify({ reading: true }), {
			topic: 'captions',
			destinationIdentities: undefined
		});
		expect(service.areCaptionsEnabledByUser()).toBeTrue();
	});

	it('stops transcribing, drops every caption and tells the others when turned off', async () => {
		await service.enable();
		await transcribe('hello');

		await service.disable();

		expect(service.areCaptionsEnabledByUser()).toBeFalse();
		expect(service.captions()).toEqual([]);
		expect(transcription.stop).toHaveBeenCalled();
		expect(room.unregisterTextStreamHandler).toHaveBeenCalledOnceWith('lk.transcription');
		expect(sendText).toHaveBeenCalledWith(JSON.stringify({ reading: false }), {
			topic: 'captions',
			destinationIdentities: undefined
		});
	});

	it("shows the local participant's own caption and sends it only to the participants showing subtitles", async () => {
		await announce(BOB.identity, true);
		await service.enable();

		speak('hello every');
		await flushSends();

		expect(service.captions()).toEqual([
			jasmine.objectContaining({ participantIdentity: 'alice', text: 'hello every', isFinal: false })
		]);
		expect(captionSends()).toEqual([
			[
				'hello every',
				{
					topic: 'lk.transcription',
					destinationIdentities: ['bob'],
					attributes: {
						'lk.transcription_final': 'false',
						'lk.transcribed_track_id': 'TR_alice',
						'lk.segment_id': 'seg-1'
					}
				}
			]
		]);
	});

	it("gives the model the others' finished utterances as context for the local microphone", async () => {
		await service.enable();
		await transcribe('Do we need', { final: false });
		await transcribe('Do we need FilePond?');

		expect(transcription.heard.calls.allArgs()).toEqual([['Bob', 'Do we need FilePond?']]);
	});

	it('sends the final text of an utterance after its interim text', async () => {
		await announce(BOB.identity, true);
		await service.enable();

		speak('hello every');
		speak('Hello everyone.', true);
		await flushSends();

		expect(captionSends().map(([text, options]) => [text, options.attributes['lk.transcription_final']])).toEqual([
			['hello every', 'false'],
			['Hello everyone.', 'true']
		]);
		expect(texts()).toEqual(['Hello everyone.']);
	});

	it('sends no captions while nobody else shows subtitles', async () => {
		await service.enable();

		speak('anyone there?', true);
		await flushSends();

		expect(texts()).toEqual(['anyone there?']);
		expect(captionSends()).toEqual([]);
	});

	it('stops sending captions to a participant who hid subtitles or left', async () => {
		await announce(BOB.identity, true);
		await announce(CAROL.identity, true);
		await service.enable();

		await announce(BOB.identity, false);
		roomListeners.get(RoomEvent.ParticipantDisconnected)!(CAROL);
		speak('still here', true);
		await flushSends();

		expect(captionSends()).toEqual([]);
	});

	describe('subtitle generation (comeet)', () => {
		it('asks who shows subtitles once it can receive the answers', () => {
			expect(room.registerTextStreamHandler).toHaveBeenCalledWith('captions', jasmine.any(Function));
			expect(captionsSignals()).toEqual([
				[
					JSON.stringify({ reading: false, askWhoReads: true }),
					{ topic: 'captions', destinationIdentities: undefined }
				]
			]);
		});

		it('downloads and transcribes nothing while nobody in the meeting shows subtitles', async () => {
			await announce(BOB.identity, false, true);

			expect(transcription.start).not.toHaveBeenCalled();
		});

		it('transcribes the local microphone for another participant who shows subtitles, without showing it locally', async () => {
			await announce(BOB.identity, true);

			speak('hello', true);
			await flushSends();

			expect(transcription.start).toHaveBeenCalledOnceWith(room, jasmine.any(Function));
			expect(texts()).toEqual([]);
			expect(captionSends().map(([text, options]) => [text, options.destinationIdentities])).toEqual([
				['hello', ['bob']]
			]);
		});

		it('starts on joining a meeting where someone already shows subtitles, once they answer', async () => {
			await announce(CAROL.identity, true);

			expect(transcription.start).toHaveBeenCalledTimes(1);
		});

		it('keeps transcribing while anyone shows subtitles and stops when the last viewer hides them or leaves', async () => {
			await announce(BOB.identity, true);
			await announce(CAROL.identity, true);

			await announce(BOB.identity, false);
			expect(transcription.stop).not.toHaveBeenCalled();

			roomListeners.get(RoomEvent.ParticipantDisconnected)!(CAROL);
			expect(transcription.stop).toHaveBeenCalledTimes(1);
			expect(transcription.start).toHaveBeenCalledTimes(1);
		});

		it('keeps transcribing for the others after the local participant hides subtitles', async () => {
			await service.enable();
			await announce(BOB.identity, true);

			await service.disable();
			expect(transcription.stop).not.toHaveBeenCalled();

			await announce(BOB.identity, false);
			expect(transcription.stop).toHaveBeenCalledTimes(1);
		});

		it('transcribes nothing while subtitle generation is switched off, even when subtitles are shown', async () => {
			service.setGenerationEnabled(false);

			await service.enable();
			await announce(BOB.identity, true);

			expect(transcription.start).not.toHaveBeenCalled();
			expect(setSubtitleGeneration).toHaveBeenCalledOnceWith(false);
		});

		it('stops when subtitle generation is switched off and starts again when it is switched back on', async () => {
			await announce(BOB.identity, true);

			service.setGenerationEnabled(false);
			expect(transcription.stop).toHaveBeenCalledTimes(1);

			service.setGenerationEnabled(true);
			expect(transcription.start).toHaveBeenCalledTimes(2);
			expect(service.generationEnabled()).toBeTrue();
		});

		it('keeps subtitle generation off when it was switched off before', async () => {
			service.destroy();
			storedGeneration = false;
			service = TestBed.runInInjectionContext(() => new MeetingCaptionsService());
			service.initialize(room);

			await announce(BOB.identity, true);

			expect(service.generationEnabled()).toBeFalse();
			expect(transcription.start).not.toHaveBeenCalled();
		});

		it('stops transcribing when the meeting is left', async () => {
			await service.enable();

			service.destroy();

			expect(transcription.stop).toHaveBeenCalledTimes(1);
		});

		it('tells a participant who just joined that it shows subtitles', async () => {
			await service.enable();
			sendText.calls.reset();

			await announce(CAROL.identity, false, true);

			expect(captionsSignals()).toEqual([
				[JSON.stringify({ reading: true }), { topic: 'captions', destinationIdentities: ['carol'] }]
			]);
		});

		it('tells a participant who just joined nothing while it does not show subtitles', async () => {
			sendText.calls.reset();

			await announce(CAROL.identity, false, true);

			expect(sendText).not.toHaveBeenCalled();
		});

		it('ignores announcements of participants the meeting does not know', async () => {
			await announce('ghost', true);

			expect(transcription.start).not.toHaveBeenCalled();
		});
	});

	describe('captions on video tiles (comeet)', () => {
		const bottomTexts = () => service.captionsWithoutTile().map((caption) => caption.text);

		it("gives each speaker's latest caption for their video tile", async () => {
			await service.enable();

			await transcribe('hel', { final: false });
			await transcribe('hello');
			await transcribe('hi', { identity: CAROL.identity, trackId: 'TR_carol' });
			speak('hey');

			const latest = service.tileCaptionBySpeaker();
			expect(latest.get('bob')?.text).toBe('hello');
			expect(latest.get('carol')?.text).toBe('hi');
			expect(latest.get('alice')?.text).toBe('hey');
		});

		it('shows the captions of a speaker at the bottom only while no video tile shows them', async () => {
			await service.enable();
			await transcribe('hello');
			expect(bottomTexts()).toEqual(['hello']);

			const releaseGridTile = service.showCaptionsOnTile(BOB.identity);
			const releaseFloatingTile = service.showCaptionsOnTile(BOB.identity);
			expect(bottomTexts()).toEqual([]);

			releaseGridTile();
			expect(bottomTexts()).toEqual([]);

			releaseFloatingTile();
			expect(bottomTexts()).toEqual(['hello']);
		});

		it('shows every caption at the bottom and none on the tiles while a remote participant shares their screen', async () => {
			await service.enable();
			service.showCaptionsOnTile(BOB.identity);
			service.showCaptionsOnTile(CAROL.identity);
			await transcribe('hello');
			await transcribe('hi', { identity: CAROL.identity, trackId: 'TR_carol' });
			expect(bottomTexts()).toEqual([]);

			remoteParticipants.set([BOB, { ...CAROL, isScreenShareEnabled: true }]);

			expect(bottomTexts()).toEqual(['hello', 'hi']);
			expect(service.tileCaptionBySpeaker().size).toBe(0);

			remoteParticipants.set(REMOTE_PARTICIPANTS);

			expect(bottomTexts()).toEqual([]);
			expect(service.tileCaptionBySpeaker().get('bob')?.text).toBe('hello');
		});

		it('shows every caption at the bottom while the local participant shares their screen', async () => {
			await service.enable();
			service.showCaptionsOnTile(BOB.identity);
			await transcribe('hello');

			localParticipant.set({ ...ALICE, isScreenShareEnabled: true });

			expect(bottomTexts()).toEqual(['hello']);
			expect(service.tileCaptionBySpeaker().has('bob')).toBeFalse();
		});
	});

	describe('transcript (comeet)', () => {
		it('records an utterance once, its interim text replaced by its final text', async () => {
			await service.enable();

			await transcribe('hel', { final: false });
			await transcribe('hello wor', { final: false });
			await transcribe('hello world');
			await transcribe('and', { final: false });

			expect(transcriptLines()).toEqual([
				{ participantName: 'Bob', text: 'hello world', isFinal: true },
				{ participantName: 'Bob', text: 'and', isFinal: false }
			]);
		});

		it('keeps one entry per speaker while several speak at once, in the order they started', async () => {
			await service.enable();

			await transcribe('I think', { final: false });
			await transcribe('Sure', { final: false, identity: CAROL.identity, trackId: 'TR_carol' });
			speak('wait', true);
			await transcribe('I think so.');
			await transcribe('Sure thing.', { identity: CAROL.identity, trackId: 'TR_carol' });

			expect(transcriptLines()).toEqual([
				{ participantName: 'Bob', text: 'I think so.', isFinal: true },
				{ participantName: 'Carol', text: 'Sure thing.', isFinal: true },
				{ participantName: 'Alice', text: 'wait', isFinal: true }
			]);
		});

		it('keeps everything said since the meeting started, beyond the captions shown on the videos', async () => {
			await service.enable();

			for (const text of ['one', 'two', 'three', 'four']) {
				await transcribe(text);
			}

			expect(texts()).toEqual(['two', 'three', 'four']);
			expect(service.transcript().map((entry) => entry.text)).toEqual(['one', 'two', 'three', 'four']);
		});

		it('finishes the entry of an utterance whose caption already left the videos, without a duplicate', async () => {
			jasmine.clock().install();

			try {
				await service.enable();
				await transcribe('a long', { final: false });
				jasmine.clock().tick(3000);
				expect(texts()).toEqual([]);

				await transcribe('a long sentence.');

				expect(transcriptLines()).toEqual([
					{ participantName: 'Bob', text: 'a long sentence.', isFinal: true }
				]);
			} finally {
				jasmine.clock().uninstall();
			}
		});

		it('keeps the transcript when subtitles are hidden', async () => {
			await service.enable();
			await transcribe('hello');

			await service.disable();

			expect(service.captions()).toEqual([]);
			expect(transcriptLines()).toEqual([{ participantName: 'Bob', text: 'hello', isFinal: true }]);
		});

		it('clears the transcript when the meeting is left', async () => {
			await service.enable();
			await transcribe('hello');

			service.destroy();

			expect(service.transcript()).toEqual([]);
		});
	});

	describe('transcript panel (comeet)', () => {
		it('receives captions while the panel is open, without showing subtitles on the videos', async () => {
			await toggleTranscriptPanel();

			await transcribe('hello');
			speak('hi there', true);

			expect(service.isTranscriptPanelOpen()).toBeTrue();
			expect(service.areCaptionsEnabledByUser()).toBeFalse();
			expect(room.registerTextStreamHandler).toHaveBeenCalledWith('lk.transcription', jasmine.any(Function));
			expect(service.captions()).toEqual([]);
			expect(transcriptLines()).toEqual([
				{ participantName: 'Bob', text: 'hello', isFinal: true },
				{ participantName: 'Alice', text: 'hi there', isFinal: true }
			]);
		});

		it('counts as showing subtitles, so the local microphone and the others are transcribed', async () => {
			await toggleTranscriptPanel();

			expect(transcription.start).toHaveBeenCalledOnceWith(room, jasmine.any(Function));
			expect(captionsSignals()).toContain([
				JSON.stringify({ reading: true }),
				{ topic: 'captions', destinationIdentities: undefined }
			]);
		});

		it('tells a participant who just joined that it receives captions while the panel is open', async () => {
			await toggleTranscriptPanel();
			sendText.calls.reset();

			await announce(CAROL.identity, false, true);

			expect(captionsSignals()).toEqual([
				[JSON.stringify({ reading: true }), { topic: 'captions', destinationIdentities: ['carol'] }]
			]);
		});

		it('stops receiving once the panel closes or another panel replaces it, keeping the transcript', async () => {
			await toggleTranscriptPanel();
			await transcribe('hello');

			panelService.togglePanel(PanelType.CHAT);
			TestBed.tick();
			await flushSends();

			expect(room.unregisterTextStreamHandler).toHaveBeenCalledOnceWith('lk.transcription');
			expect(transcription.stop).toHaveBeenCalledTimes(1);
			expect(captionsSignals().at(-1)).toEqual([
				JSON.stringify({ reading: false }),
				{ topic: 'captions', destinationIdentities: undefined }
			]);
			expect(transcriptLines()).toEqual([{ participantName: 'Bob', text: 'hello', isFinal: true }]);
		});

		it('keeps receiving after the panel closes while subtitles are shown', async () => {
			await service.enable();
			await toggleTranscriptPanel();

			await toggleTranscriptPanel();

			expect(service.isTranscriptPanelOpen()).toBeFalse();
			expect(room.unregisterTextStreamHandler).not.toHaveBeenCalledWith('lk.transcription');
			expect(transcription.stop).not.toHaveBeenCalled();
		});

		it('keeps receiving for the open panel after subtitles are hidden', async () => {
			await service.enable();
			await toggleTranscriptPanel();

			await service.disable();
			await transcribe('still here');

			expect(room.unregisterTextStreamHandler).not.toHaveBeenCalledWith('lk.transcription');
			expect(service.captions()).toEqual([]);
			expect(service.transcript().map((entry) => entry.text)).toEqual(['still here']);
		});
	});

	it('shows what a participant says with their name and colour', async () => {
		await service.enable();

		await transcribe('hello everyone');

		expect(service.captions()).toEqual([
			jasmine.objectContaining({
				participantIdentity: 'bob',
				participantName: 'Bob',
				participantColor: 'rgb(255, 0, 0)',
				text: 'hello everyone',
				isFinal: true
			})
		]);
	});

	it('updates a caption being transcribed in place until its final text arrives', async () => {
		await service.enable();

		await transcribe('hel', { final: false });
		const [interim] = service.captions();
		await transcribe('hello wor', { final: false });
		await transcribe('hello world');

		expect(service.captions()).toEqual([
			jasmine.objectContaining({ id: interim.id, text: 'hello world', isFinal: true })
		]);
	});

	it('keeps a separate caption per transcribed track', async () => {
		await service.enable();

		await transcribe('from the microphone', { final: false, trackId: 'TR_mic' });
		await transcribe('from the shared tab', { final: false, trackId: 'TR_screen' });

		expect(texts()).toEqual(['from the microphone', 'from the shared tab']);
	});

	it('keeps only the three most recent captions', async () => {
		await service.enable();

		for (const text of ['one', 'two', 'three', 'four']) {
			await transcribe(text);
		}

		expect(texts()).toEqual(['two', 'three', 'four']);
	});

	it('shows a speech still being transcribed again after newer captions pushed it out', async () => {
		await service.enable();

		for (const trackId of ['TR_1', 'TR_2', 'TR_3', 'TR_4']) {
			await transcribe(`speech of ${trackId}`, { final: false, trackId });
		}

		await transcribe('still talking', { final: false, trackId: 'TR_1' });

		expect(texts()).toEqual(['speech of TR_3', 'speech of TR_4', 'still talking']);
	});

	it('ignores blank transcriptions and speakers the meeting does not know', async () => {
		await service.enable();

		await transcribe('   ');
		await transcribe('who is this', { identity: 'ghost' });

		expect(service.captions()).toEqual([]);
	});

	describe('lifetime', () => {
		beforeEach(() => jasmine.clock().install());
		afterEach(() => jasmine.clock().uninstall());

		it('removes a final caption 5 seconds after it arrives', async () => {
			await service.enable();
			await transcribe('final');

			jasmine.clock().tick(4999);
			expect(texts()).toEqual(['final']);

			jasmine.clock().tick(1);
			expect(texts()).toEqual([]);
		});

		it('removes an unfinished caption 3 seconds after its last update', async () => {
			await service.enable();
			await transcribe('still', { final: false });

			jasmine.clock().tick(2000);
			await transcribe('still talking', { final: false });
			jasmine.clock().tick(2999);
			expect(texts()).toEqual(['still talking']);

			jasmine.clock().tick(1);
			expect(texts()).toEqual([]);
		});

		it('gives a caption the final lifetime once its final text arrives', async () => {
			await service.enable();
			await transcribe('almost', { final: false });

			jasmine.clock().tick(2000);
			await transcribe('almost done');
			jasmine.clock().tick(4999);
			expect(texts()).toEqual(['almost done']);

			jasmine.clock().tick(1);
			expect(texts()).toEqual([]);
		});
	});

	describe('saved show-subtitles preference', () => {
		it('persists the user choice on enable and disable', async () => {
			await service.enable();
			expect(setShowSubtitles).toHaveBeenCalledWith(true);

			await service.disable();
			expect(setShowSubtitles).toHaveBeenCalledWith(false);
		});

		it('enables subtitles automatically on initialize when stored preference is true', () => {
			service.destroy();
			sendText.calls.reset();
			transcription.start.calls.reset();
			storedShowSubtitles = true;

			service.initialize(room);

			expect(service.areCaptionsEnabledByUser()).toBeTrue();
			expect(handlers.has('lk.transcription')).toBeTrue();
			expect(transcription.start).toHaveBeenCalledOnceWith(room, jasmine.any(Function));
			expect(captionsSignals()).toEqual([
				[
					JSON.stringify({ reading: true, askWhoReads: true }),
					{ topic: 'captions', destinationIdentities: undefined }
				]
			]);
		});

		it('does not auto-enable subtitles when autoEnable is false for the room', () => {
			service.destroy();
			sendText.calls.reset();
			transcription.start.calls.reset();
			storedShowSubtitles = true;

			service.initialize(room, { autoEnable: false });

			expect(service.areCaptionsEnabledByUser()).toBeFalse();
			expect(handlers.has('lk.transcription')).toBeFalse();
			expect(transcription.start).not.toHaveBeenCalled();
			expect(captionsSignals()).toEqual([
				[
					JSON.stringify({ reading: false, askWhoReads: true }),
					{ topic: 'captions', destinationIdentities: undefined }
				]
			]);
		});
	});
});
