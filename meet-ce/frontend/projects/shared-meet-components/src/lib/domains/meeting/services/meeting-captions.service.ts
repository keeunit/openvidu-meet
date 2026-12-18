import { Service, computed, effect, inject, signal, untracked } from '@angular/core';
import type { ILogger } from '../../../shared/models/logger.model';
import { LoggerService } from '../../../shared/services/logger.service';
import {
	Caption,
	CaptionsConfig,
	CaptionsSignalPayload,
	TRANSCRIPT_PANEL,
	TranscriptEntry
} from '../models/captions.model';
import type { RemoteParticipant, TextStreamReader } from '../openvidu-components';
import {
	ComeetStorageService,
	DataTopic,
	PanelService,
	ParticipantModel,
	ParticipantService,
	Room,
	RoomEvent
} from '../openvidu-components';
import { safeJsonParse } from '../openvidu-components/utils/utils';
import { LiveTranscriptionService, OwnCaption } from './live-transcription.service';

/** LiveKit's topic for transcriptions, which its agents use too. */
const TRANSCRIPTION_TOPIC = 'lk.transcription';

/**
 * Service responsible for managing live transcription captions.
 *
 * This service:
 * - Registers text stream handlers for LiveKit transcriptions
 * - Manages caption lifecycle (creation, updates, expiration)
 * - Handles both interim and final transcriptions
 * - Provides reactive signals for UI consumption
 *
 * comeet: there is no captions agent on the server. Each participant's browser transcribes its own microphone
 * ({@link LiveTranscriptionService}) for the whole meeting, unless the participant switched subtitle generation off in
 * the settings: what it hears is the meeting's transcript in comeet's archive. As subtitles, the text goes only to the
 * participants showing them (this participant, or another one who announced it on the `captions` topic), who see each caption on its speaker's video tile, or at the
 * bottom of the meeting while that tile is too small to read it. A participant with the transcript panel open
 * receives the captions too, and the panel lists everything received during the meeting.
 */
@Service()
export class MeetingCaptionsService {
	private readonly participantService = inject(ParticipantService);
	private readonly loggerService = inject(LoggerService);
	private readonly logger: ILogger;
	private readonly transcriptionService = inject(LiveTranscriptionService);
	private readonly storage = inject(ComeetStorageService);
	private readonly panelService = inject(PanelService);

	// Configuration with defaults
	private readonly defaultConfig: Required<CaptionsConfig> = {
		maxVisibleCaptions: 3,
		finalCaptionDuration: 5000,
		interimCaptionDuration: 3000,
		showInterimTranscriptions: true,
		autoEnable: true
	};

	private config: Required<CaptionsConfig> = { ...this.defaultConfig };

	// Store room reference for dynamic subscription
	private room: Room | null = null;

	// Reactive state
	private readonly _captions = signal<Caption[]>([]);
	private readonly _areCaptionsEnabledByUser = signal<boolean>(false);
	private readonly _generationEnabled = signal(this.storage.getSubtitleGeneration());
	/** comeet: identities of the remote participants showing subtitles, who are sent this participant's captions. */
	private readonly _viewers = signal<ReadonlySet<string>>(new Set());
	/** comeet: how many video tiles show the captions of each participant, by identity. */
	private readonly _captionTiles = signal<ReadonlyMap<string, number>>(new Map());
	/** comeet: every utterance received during the meeting, in the order they started. */
	private readonly _transcript = signal<TranscriptEntry[]>([]);

	/**
	 * Current list of active captions
	 */
	readonly captions = this._captions.asReadonly();
	/**
	 * Whether captions are enabled by the user
	 *
	 * comeet: the "Show subtitles" toggle of the toolbar.
	 */
	readonly areCaptionsEnabledByUser = this._areCaptionsEnabledByUser.asReadonly();
	/** comeet: whether this participant lets their browser transcribe their microphone ("Subtitle generation"). */
	readonly generationEnabled = this._generationEnabled.asReadonly();
	/** comeet: what the transcription of the local microphone is doing ('off' while nobody shows subtitles). */
	readonly transcriptionState = this.transcriptionService.state;
	/** comeet: whether the local microphone is on, so the others can read what this participant says. */
	readonly isMicrophoneTranscribed = this.transcriptionService.microphoneOn;
	/** comeet: every utterance received during the meeting, for the transcript panel. */
	readonly transcript = this._transcript.asReadonly();
	/** comeet: whether the transcript panel is open, which receives the captions even while subtitles are hidden. */
	readonly isTranscriptPanelOpen = computed(() => {
		const panel = this.panelService.panelOpened();

		return panel.isOpened && panel.panelType === TRANSCRIPT_PANEL;
	});
	/**
	 * comeet: a shared screen leaves the camera tiles too small to read a subtitle on (testing showed several
	 * sentences cramped on them), so meanwhile every subtitle is shown at the bottom of the meeting.
	 */
	private readonly isScreenShared = computed(
		() =>
			!!this.participantService.localParticipant()?.isScreenShareEnabled ||
			this.participantService.remoteParticipants().some((participant) => participant.isScreenShareEnabled)
	);
	/** comeet: the latest caption of each participant, by identity, for their video tile. */
	readonly tileCaptionBySpeaker = computed(
		() =>
			new Map(
				this.isScreenShared()
					? []
					: this._captions().map((caption) => [caption.participantIdentity, caption] as const)
			)
	);
	/** comeet: captions of participants without a video tile showing them, shown at the bottom of the meeting instead. */
	readonly captionsWithoutTile = computed(() =>
		this._captions().filter(
			(caption) => this.isScreenShared() || !this._captionTiles().has(caption.participantIdentity)
		)
	);

	// Map to track expiration timeouts
	private expirationTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

	// Map to track interim captions by participant and track
	private interimCaptionMap = new Map<string, string>(); // key: `${participantIdentity}-${trackId}`
	/** comeet: the transcript entry of the utterance each participant's track is still speaking, by the same key. */
	private interimTranscriptEntries = new Map<string, string>();

	/** comeet: sends this participant's captions one after the other, so a final text never overtakes its interim. */
	private sending: Promise<void> = Promise.resolve();
	/** comeet: whether the local microphone is being transcribed (also when that failed, until it is stopped). */
	private generating = false;
	/** comeet: whether this participant receives the captions of the others and announced it. */
	private receiving = false;

	constructor() {
		this.logger = this.loggerService.get('OpenVidu Meet - MeetingCaptionsService');
		// comeet: opening the transcript panel shows live captions right away, also with subtitles hidden.
		effect(() => {
			this.isTranscriptPanelOpen();
			untracked(() => void this.updateReceiving());
		});
	}

	/**
	 * Initializes the captions service by registering text stream handlers.
	 *
	 * @param room The LiveKit Room instance
	 * @param config Optional configuration for caption behavior
	 */
	initialize(room: Room, config?: CaptionsConfig): void {
		if (!room) {
			this.logger.e('Cannot initialize captions: room is undefined');
			return;
		}

		// Store room reference
		this.room = room;

		// Merge provided config with defaults
		this.config = { ...this.defaultConfig, ...config };

		// comeet: who shows subtitles is followed all along, so "Show subtitles" is only a local switch.
		room.registerTextStreamHandler(DataTopic.CAPTIONS, this.handleCaptionsSignal);
		room.on(RoomEvent.ParticipantDisconnected, this.onParticipantDisconnected);
		// Subtitles default to on and remember the user's last setting in this browser.
		const showOnJoin = this.config.autoEnable && this.storage.getShowSubtitles();

		if (showOnJoin) {
			this._areCaptionsEnabledByUser.set(true);
			this.receiving = true;
			room.registerTextStreamHandler(TRANSCRIPTION_TOPIC, this.handleTranscription.bind(this));
		}

		this.updateGeneration();

		// Asked only now that the answers can be received: the others can't tell when this participant is listening.
		void this.sendCaptionsSignal({ reading: showOnJoin, askWhoReads: true });

		this.logger.d('Meeting Captions service initialized (ready to subscribe)');
	}

	/**
	 * Enables captions by registering the transcription handler.
	 * This is called when the user activates captions.
	 *
	 * comeet: "Show subtitles" on. Every participant with subtitle generation on starts transcribing their microphone.
	 */
	async enable(): Promise<void> {
		if (!this.room) {
			this.logger.e('Cannot enable captions: room is not initialized');
			return;
		}

		if (this._areCaptionsEnabledByUser()) {
			this.logger.d('Captions already enabled');
			return;
		}

		this._areCaptionsEnabledByUser.set(true);
		this.storage.setShowSubtitles(true);
		await this.updateReceiving();
		this.logger.d('Captions enabled');
	}

	/**
	 * Disables captions by clearing all captions and stopping transcription.
	 * This is called when the user deactivates captions.
	 *
	 * comeet: the local microphone stays transcribed while other participants still show subtitles, and the captions
	 * keep coming in while the transcript panel is open. The transcript is kept.
	 */
	async disable(): Promise<void> {
		if (!this._areCaptionsEnabledByUser()) {
			this.logger.d('Captions already disabled');
			return;
		}

		// Clear all active captions immediately so the UI reflects the disabled state.
		this.clearAllCaptions();
		this._areCaptionsEnabledByUser.set(false);
		this.storage.setShowSubtitles(false);
		await this.updateReceiving();
		this.logger.d('Captions disabled');
	}

	/** comeet: switches subtitle generation on or off for this browser (persisted). */
	setGenerationEnabled(enabled: boolean): void {
		this._generationEnabled.set(enabled);
		this.storage.setSubtitleGeneration(enabled);
		this.updateGeneration();
	}

	/**
	 * comeet: the element around the captions at the bottom of the meeting while it shows any, which the video
	 * tiles keep their own captions clear of (see tile-caption-placement.ts).
	 */
	readonly captionBar = signal<HTMLElement | null>(null);

	/**
	 * comeet: a video tile shows the captions of the participant with this identity, so they are left out of the
	 * captions at the bottom of the meeting. Call the returned function once the tile is gone.
	 */
	showCaptionsOnTile(identity: string): () => void {
		this._captionTiles.update((tiles) => new Map(tiles).set(identity, (tiles.get(identity) ?? 0) + 1));

		return () =>
			this._captionTiles.update((tiles) => {
				const remaining = new Map(tiles);
				const count = tiles.get(identity)! - 1;

				if (count) remaining.set(identity, count);
				else remaining.delete(identity);

				return remaining;
			});
	}

	/**
	 * Cleans up all captions and timers.
	 */
	destroy(): void {
		this.clearAllCaptions();

		if (this.room) {
			if (this.receiving) this.room.unregisterTextStreamHandler(TRANSCRIPTION_TOPIC);

			this.room.unregisterTextStreamHandler(DataTopic.CAPTIONS);
			this.room.off(RoomEvent.ParticipantDisconnected, this.onParticipantDisconnected);
		}

		this.room = null;
		this.receiving = false;
		this._areCaptionsEnabledByUser.set(false);
		this._viewers.set(new Set());
		this._transcript.set([]);
		this.interimTranscriptEntries.clear();
		this.updateGeneration();
		this.logger.d('Meeting Captions service destroyed');
	}

	/**
	 * Manually clears all active captions.
	 */
	clearAllCaptions(): void {
		// Clear all expiration timers
		this.expirationTimeouts.forEach((timeout) => clearTimeout(timeout));
		this.expirationTimeouts.clear();
		this.interimCaptionMap.clear();

		// Clear captions
		this._captions.set([]);
		this.logger.d('All captions cleared');
	}

	/**
	 * comeet: receives the captions of the others exactly while this participant shows subtitles or has the transcript
	 * panel open, and tells the others, who send their captions only to those who receive them.
	 */
	private async updateReceiving(): Promise<void> {
		const wanted = !!this.room && (this._areCaptionsEnabledByUser() || this.isTranscriptPanelOpen());

		if (wanted === this.receiving) return;

		this.receiving = wanted;

		if (wanted) this.room!.registerTextStreamHandler(TRANSCRIPTION_TOPIC, this.handleTranscription.bind(this));
		else this.room!.unregisterTextStreamHandler(TRANSCRIPTION_TOPIC);

		await this.sendCaptionsSignal({ reading: wanted });
	}

	/**
	 * comeet: transcribes the local microphone during the meeting, unless subtitle generation is switched off or the
	 * room has no captions (an end-to-end encrypted one, whose text must not leave the browsers either).
	 */
	private updateGeneration(): void {
		const wanted = !!this.room && this.config.autoEnable && this._generationEnabled();

		if (wanted === this.generating) return;

		this.generating = wanted;

		if (wanted) this.transcriptionService.start(this.room!, this.publishOwnCaption);
		else this.transcriptionService.stop();
	}

	/** comeet: shows this participant's own caption (when receiving captions) and sends it to the viewers. */
	private readonly publishOwnCaption = ({ text, isFinal, trackId, segmentId }: OwnCaption): void => {
		const localParticipant = this.participantService.localParticipant();

		if (!localParticipant) return;

		if (this.receiving) this.showTranscription(localParticipant, text, isFinal, trackId);

		const viewers = [...this._viewers()];

		if (!viewers.length) return;

		// The attributes LiveKit's agents send, which handleTranscription() reads on the other side.
		const attributes = {
			'lk.transcription_final': String(isFinal),
			'lk.transcribed_track_id': trackId,
			'lk.segment_id': segmentId
		};
		this.sending = this.sending
			.then(() =>
				this.participantService.sendText(text, {
					topic: TRANSCRIPTION_TOPIC,
					destinationIdentities: viewers,
					attributes
				})
			)
			.catch((error) => this.logger.w('Could not send a caption:', error));
	};

	/** comeet: tells the others (or the given participants) whether this participant shows subtitles. */
	private async sendCaptionsSignal(payload: CaptionsSignalPayload, destinationIdentities?: string[]): Promise<void> {
		try {
			await this.participantService.sendText(JSON.stringify(payload), {
				topic: DataTopic.CAPTIONS,
				destinationIdentities
			});
		} catch (error) {
			this.logger.w('Could not announce the captions state:', error);
		}
	}

	private readonly handleCaptionsSignal = async (
		reader: TextStreamReader,
		{ identity }: { identity: string }
	): Promise<void> => {
		const payload = safeJsonParse<CaptionsSignalPayload>(await reader.readAll());

		if (!payload || !this.participantService.getRemoteParticipantByIdentity(identity)) return;

		if (payload.askWhoReads && this.receiving) {
			void this.sendCaptionsSignal({ reading: true }, [identity]);
		}

		this._viewers.update((viewers) => {
			const updated = new Set(viewers);

			if (payload.reading) updated.add(identity);
			else updated.delete(identity);

			return updated;
		});
	};

	private readonly onParticipantDisconnected = (participant: RemoteParticipant): void => {
		this._viewers.update((viewers) => {
			const updated = new Set(viewers);
			updated.delete(participant.identity);
			return updated;
		});
	};

	/**
	 * Handles incoming transcription data.
	 *
	 * @param data Transcription data from LiveKit
	 */
	private async handleTranscription(
		reader: TextStreamReader,
		{ identity: participantIdentity }: { identity: string }
	): Promise<void> {
		try {
			const text = await reader.readAll();
			const isFinal = reader.info.attributes?.['lk.transcription_final'] === 'true';
			const trackId = reader.info.attributes?.['lk.transcribed_track_id'] || '';

			// Get full participant model from ParticipantService
			const participant = this.participantService.getParticipantByIdentity(
				participantIdentity
			) as ParticipantModel;

			if (!participant) {
				this.logger.e(`Participant with identity ${participantIdentity} not found for transcription`);
				return;
			}

			// comeet: what the others said is context for transcribing this participant's own microphone.
			if (isFinal) this.transcriptionService.heard(participant.name || participant.identity, text);

			this.showTranscription(participant, text, isFinal, trackId);
		} catch (error) {
			this.logger.e('Error reading transcription stream:', error);
		}
	}

	/** Shows a participant's transcribed text: a remote one's as it arrives, or (comeet) the local one's own. */
	private showTranscription(participant: ParticipantModel, text: string, isFinal: boolean, trackId: string): void {
		if (!text || text.trim() === '') {
			return;
		}

		// Generate a unique key for this participant's track
		const key = `${participant.identity}-${trackId}`;

		this.addToTranscript(key, participant, text, isFinal);

		// comeet: received for the transcript panel only while subtitles are hidden.
		if (!this._areCaptionsEnabledByUser()) return;

		if (isFinal) {
			// Handle final transcription
			this.handleFinalTranscription(key, participant, text, trackId);
		} else {
			// Handle interim transcription (if enabled)
			if (this.config.showInterimTranscriptions) {
				this.handleInterimTranscription(key, participant, text, trackId);
			}
		}
	}

	/**
	 * comeet: writes an utterance into the transcript: its interim text replaces the previous one in place, and its
	 * final text closes the entry, so the next utterance of the same track starts a new one.
	 */
	private addToTranscript(key: string, participant: ParticipantModel, text: string, isFinal: boolean): void {
		const participantName = participant.name || participant.identity;
		const interimEntryId = this.interimTranscriptEntries.get(key);

		if (interimEntryId) {
			this._transcript.update((entries) =>
				entries.map((entry) =>
					entry.id === interimEntryId ? { ...entry, text, isFinal, participantName } : entry
				)
			);
		} else {
			const entry: TranscriptEntry = {
				id: this.generateCaptionId(),
				participantIdentity: participant.identity,
				participantName,
				participantColor: participant.colorProfile,
				text,
				isFinal,
				timestamp: Date.now()
			};
			this._transcript.update((entries) => [...entries, entry]);

			if (!isFinal) this.interimTranscriptEntries.set(key, entry.id);
		}

		if (isFinal) this.interimTranscriptEntries.delete(key);
	}

	/**
	 * Handles final transcription by creating or updating a caption.
	 *
	 * @param key Unique key for the participant's track
	 * @param participantIdentity Participant identity
	 * @param participantName Participant display name
	 * @param text Transcribed text
	 * @param trackId Track ID being transcribed
	 */
	private handleFinalTranscription(key: string, participant: ParticipantModel, text: string, trackId: string): void {
		const currentCaptions = this._captions();

		const displayName = participant?.name || participant?.identity;

		// Check if there's an interim caption for this key
		const interimCaptionId = this.interimCaptionMap.get(key);

		if (interimCaptionId) {
			// Update existing interim caption to final
			const updatedCaptions = currentCaptions.map((caption) => {
				if (caption.id === interimCaptionId) {
					// Clear old expiration timer
					this.clearExpirationTimer(caption.id);

					// Return updated caption
					return {
						...caption,
						text,
						isFinal: true,
						timestamp: Date.now(),
						participantName: participant.name || participant.identity,
						participantColor: participant.colorProfile
					};
				}

				return caption;
			});

			this._captions.set(updatedCaptions);

			// Set new expiration timer
			this.setExpirationTimer(interimCaptionId, this.config.finalCaptionDuration);

			// Remove from interim map
			this.interimCaptionMap.delete(key);
		} else {
			// Create new final caption
			this.addNewCaption(participant, text, trackId, true);
		}

		this.logger.d(`Final transcription for ${displayName}: "${text}"`);
	}

	/**
	 * Handles interim transcription by creating or updating a caption.
	 *
	 * @param key Unique key for the participant's track
	 * @param participantIdentity Participant identity
	 * @param participantName Participant display name
	 * @param text Transcribed text
	 * @param trackId Track ID being transcribed
	 */
	private handleInterimTranscription(
		key: string,
		participant: ParticipantModel,
		text: string,
		trackId: string
	): void {
		const currentCaptions = this._captions();
		const participantName = participant.name || participant.identity;

		// Check if there's already an interim caption for this key
		const existingInterimId = this.interimCaptionMap.get(key);

		if (existingInterimId) {
			// Update existing interim caption
			const updatedCaptions = currentCaptions.map((caption) => {
				if (caption.id === existingInterimId) {
					// Clear old expiration timer
					this.clearExpirationTimer(caption.id);

					// Return updated caption
					return {
						...caption,
						text,
						timestamp: Date.now(),
						participantName: participant.name || participant.identity,
						participantColor: participant.colorProfile
					};
				}

				return caption;
			});

			this._captions.set(updatedCaptions);

			// Reset expiration timer
			this.setExpirationTimer(existingInterimId, this.config.interimCaptionDuration);
		} else {
			// Create new interim caption
			const captionId = this.addNewCaption(participant, text, trackId, false);

			// Track this interim caption
			this.interimCaptionMap.set(key, captionId);
		}

		this.logger.d(`Interim transcription for ${participantName}: "${text}"`);
	}

	/**
	 * Adds a new caption to the list.
	 *
	 * @param participantIdentity Participant identity
	 * @param participantName Participant display name
	 * @param text Transcribed text
	 * @param trackId Track ID being transcribed
	 * @param isFinal Whether this is a final transcription
	 * @returns The ID of the created caption
	 */
	private addNewCaption(participant: ParticipantModel, text: string, trackId: string, isFinal: boolean): string {
		const caption: Caption = {
			id: this.generateCaptionId(),
			participantIdentity: participant.identity,
			participantName: participant.name || participant.identity,
			participantColor: participant.colorProfile,
			text,
			isFinal,
			trackId,
			timestamp: Date.now()
		};

		this._captions.update((captions) => [...captions, caption]);
		this._captions()
			.slice(0, -this.config.maxVisibleCaptions)
			.forEach(({ id }) => this.removeCaption(id));

		// Set expiration timer
		const duration = isFinal ? this.config.finalCaptionDuration : this.config.interimCaptionDuration;
		this.setExpirationTimer(caption.id, duration);

		return caption.id;
	}

	/**
	 * Sets an expiration timer for a caption.
	 *
	 * @param captionId Caption ID
	 * @param duration Duration in milliseconds
	 */
	private setExpirationTimer(captionId: string, duration: number): void {
		// Clear existing timer if any
		this.clearExpirationTimer(captionId);

		// Set new timer
		const timeout = setTimeout(() => {
			this.removeCaption(captionId);
		}, duration);

		this.expirationTimeouts.set(captionId, timeout);
	}

	/**
	 * Clears the expiration timer for a caption.
	 *
	 * @param captionId Caption ID
	 */
	private clearExpirationTimer(captionId: string): void {
		const timeout = this.expirationTimeouts.get(captionId);

		if (timeout) {
			clearTimeout(timeout);
			this.expirationTimeouts.delete(captionId);
		}
	}

	/**
	 * Removes a caption from the list.
	 *
	 * @param captionId Caption ID to remove
	 */
	private removeCaption(captionId: string): void {
		this.clearExpirationTimer(captionId);

		const currentCaptions = this._captions();
		const updatedCaptions = currentCaptions.filter((caption) => caption.id !== captionId);

		this._captions.set(updatedCaptions);

		// Clean up interim map if necessary
		for (const [key, id] of this.interimCaptionMap.entries()) {
			if (id === captionId) {
				this.interimCaptionMap.delete(key);
				break;
			}
		}

		this.logger.d(`Caption ${captionId} removed`);
	}

	/**
	 * Generates a unique caption ID.
	 *
	 * @returns Unique caption ID
	 */
	private generateCaptionId(): string {
		return `caption-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
	}
}
