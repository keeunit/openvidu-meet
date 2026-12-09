import { inject, Service } from '@angular/core';
import { BrowserStorageService } from '../../../../../shared/services/browser-storage.service';

/** comeet: browser-storage keys of the comeet additions (all in `localStorage`, shared across tabs). */
export enum ComeetStorageKeys {
	PARTICIPANT_VOLUMES = 'participantVolumes',
	SPATIAL_AUDIO = 'spatialAudio',
	SPATIAL_AUDIO_SPREAD = 'spatialAudioSpread',
	HEAD_TRACKING = 'headTracking',
	SPATIAL_AUDIO_DEBUG = 'spatialAudioDebug',
	HOLD_MUSIC = 'holdMusic',
	NOISE_SUPPRESSION = 'noiseSuppression',
	NOISE_SUPPRESSION_STRENGTH = 'noiseSuppressionStrength',
	SUBTITLE_GENERATION = 'subtitleGeneration',
	SHOW_SUBTITLES = 'showSubtitles'
}

/**
 * comeet: persists the preferences of the comeet additions (participant volumes, spatial audio,
 * hold music, noise suppression, subtitle generation) through the shared {@link BrowserStorageService} engine. The values
 * stored before 3.10 (under `ovComponents-`) are moved over by `migrateLegacyStorage`.
 */
@Service()
export class ComeetStorageService {
	private readonly storage = inject(BrowserStorageService);

	/** Local playback volume per remote participant identity (1 = unchanged); see ParticipantVolumeService. */
	getParticipantVolumes(): Record<string, number> {
		return this.storage.get<Record<string, number>>(ComeetStorageKeys.PARTICIPANT_VOLUMES) ?? {};
	}

	setParticipantVolumes(volumes: Record<string, number>): void {
		this.storage.set(ComeetStorageKeys.PARTICIPANT_VOLUMES, volumes);
	}

	/** Local spatial audio mode ('off', 'panner' or 'thk'); see SpatialAudioService. */
	getSpatialAudioMode(): string | null {
		return this.storage.get<string>(ComeetStorageKeys.SPATIAL_AUDIO);
	}

	setSpatialAudioMode(mode: string): void {
		this.storage.set(ComeetStorageKeys.SPATIAL_AUDIO, mode);
	}

	/** Factor on the spatial audio directions (1 = physically accurate); see SpatialAudioService. */
	getSpatialAudioSpread(): number | null {
		return this.storage.get<number>(ComeetStorageKeys.SPATIAL_AUDIO_SPREAD);
	}

	setSpatialAudioSpread(spread: number): void {
		this.storage.set(ComeetStorageKeys.SPATIAL_AUDIO_SPREAD, spread);
	}

	/** Whether spatial audio follows the user's head (camera-based head tracking); see HeadTrackingService. */
	getHeadTracking(): boolean {
		return this.storage.get<boolean>(ComeetStorageKeys.HEAD_TRACKING) ?? false;
	}

	setHeadTracking(enabled: boolean): void {
		this.storage.set(ComeetStorageKeys.HEAD_TRACKING, enabled);
	}

	/** Whether the spatial audio angles are shown on the video tiles (debug); see SpatialAudioService. */
	getSpatialAudioDebug(): boolean {
		return this.storage.get<boolean>(ComeetStorageKeys.SPATIAL_AUDIO_DEBUG) ?? false;
	}

	setSpatialAudioDebug(enabled: boolean): void {
		this.storage.set(ComeetStorageKeys.SPATIAL_AUDIO_DEBUG, enabled);
	}

	/** Whether hold music plays while the user is alone in a meeting (on by default); see HoldMusicService. */
	getHoldMusic(): boolean {
		return this.storage.get<boolean>(ComeetStorageKeys.HOLD_MUSIC) ?? true;
	}

	setHoldMusic(enabled: boolean): void {
		this.storage.set(ComeetStorageKeys.HOLD_MUSIC, enabled);
	}

	/**
	 * Whether DeepFilterNet noise suppression runs on the microphone, or undefined when the user never chose
	 * (AudioTrackProcessorService then decides from the device).
	 */
	getNoiseSuppression(): boolean | undefined {
		return this.storage.get<boolean>(ComeetStorageKeys.NOISE_SUPPRESSION) ?? undefined;
	}

	setNoiseSuppression(enabled: boolean): void {
		this.storage.set(ComeetStorageKeys.NOISE_SUPPRESSION, enabled);
	}

	/** How much noise suppression may attenuate noise, in dB. */
	getNoiseSuppressionStrength(): number | undefined {
		return this.storage.get<number>(ComeetStorageKeys.NOISE_SUPPRESSION_STRENGTH) ?? undefined;
	}

	setNoiseSuppressionStrength(db: number): void {
		this.storage.set(ComeetStorageKeys.NOISE_SUPPRESSION_STRENGTH, db);
	}

	/**
	 * Whether this browser transcribes the microphone while someone in the meeting shows subtitles (on by default);
	 * see MeetingCaptionsService.
	 */
	getSubtitleGeneration(): boolean {
		return this.storage.get<boolean>(ComeetStorageKeys.SUBTITLE_GENERATION) ?? true;
	}

	setSubtitleGeneration(enabled: boolean): void {
		this.storage.set(ComeetStorageKeys.SUBTITLE_GENERATION, enabled);
	}

	/**
	 * Whether subtitles are shown on the videos when joining a meeting (on by default);
	 * see MeetingCaptionsService.
	 */
	getShowSubtitles(): boolean {
		return this.storage.get<boolean>(ComeetStorageKeys.SHOW_SUBTITLES) ?? true;
	}

	setShowSubtitles(enabled: boolean): void {
		this.storage.set(ComeetStorageKeys.SHOW_SUBTITLES, enabled);
	}
}
