import { Component, computed, effect, ElementRef, inject, input, OnDestroy, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSliderModule } from '@angular/material/slider';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MeetingCaptionsService } from '../../../services/meeting-captions.service';
import { MeetingReactionsService } from '../../../services/meeting-reactions.service';
import { AvatarView, DEFAULT_AVATAR_VIEW } from '../../models/avatar-view.model';
import { ParticipantStream } from '../../models/participant.model';
import { REACTION_NAME_KEYS } from '../../models/reaction.model';
import { TranslatePipe } from '../../pipes/translate.pipe';
import { MeetingUiConfigService } from '../../services/config/meeting-ui-config.service';
import { SmartLayoutService } from '../../services/layout/smart-layout.service';
import { StreamLayoutStateService } from '../../services/layout/stream-layout-state.service';
import { ParticipantService } from '../../services/participant/participant.service';
import { ParticipantVolumeService } from '../../services/participant/participant-volume.service';
import { SpatialAudioService } from '../../services/spatial-audio/spatial-audio.service';
import { AudioWaveComponent } from '../audio-wave/audio-wave.component';
import { ConnectionQualityIndicatorComponent } from '../connection-quality-indicator/connection-quality-indicator.component';
import { ReactionComponent } from '../reaction/reaction.component';
import { VideoElementComponent } from '../video-element/video-element.component';
import { keepTileCaptionClear } from './tile-caption-placement';

/**
 * comeet: a camera tile narrower or lower than this (px) leaves its participant's subtitles at the bottom of the
 * meeting, where they have room to be read.
 */
const MIN_CAPTION_TILE_WIDTH = 280;
const MIN_CAPTION_TILE_HEIGHT = 180;

/**
 * The **StreamComponent** is hosted inside of the {@link LayoutComponent}.
 * It is in charge of displaying the participant video stream in the videoconference layout.
 */
@Component({
	selector: 'ov-stream',
	imports: [
		MatButtonModule,
		MatIconModule,
		MatSliderModule,
		MatTooltipModule,
		TranslatePipe,
		AudioWaveComponent,
		ConnectionQualityIndicatorComponent,
		ReactionComponent,
		VideoElementComponent
	],
	templateUrl: './stream.component.html',
	styleUrls: ['./stream.component.scss']
})
export class StreamComponent implements OnDestroy {
	private readonly layoutService = inject(SmartLayoutService);
	private readonly streamLayoutService = inject(StreamLayoutStateService);
	private readonly participantService = inject(ParticipantService);
	private readonly libService = inject(MeetingUiConfigService);
	private readonly reactionsService = inject(MeetingReactionsService);
	private readonly volumeService = inject(ParticipantVolumeService);
	private readonly spatialAudio = inject(SpatialAudioService);
	private readonly captionsService = inject(MeetingCaptionsService);

	/** comeet: debug overlay with the angle this stream's voice is played from (spatial audio debug mode). */
	readonly spatialAngle = computed(() => {
		const stream = this.stream();

		if (!stream || stream.participant.isLocal || !this.spatialAudio.enabled() || !this.spatialAudio.debug())
			return undefined;

		return this.spatialAudio.debugAngles()[
			SpatialAudioService.key(stream.participant.identity, stream.isScreenStream)
		];
	});

	/** comeet: a signed angle for the debug overlay, e.g. "+12.5°". */
	formatAngle(degrees: number): string {
		return `${degrees > 0 ? '+' : degrees < 0 ? '−' : '±'}${Math.abs(degrees)}°`;
	}

	/** comeet: local playback volume of this participant, shared with the participants panel. */
	// The sliders work in whole percent: a fractional value would be snapped to the default step of 1
	// when a slider is created (e.g. the tile controls on every hover) before its step is applied.
	readonly maxPercent = ParticipantVolumeService.MAX * 100;
	readonly stepPercent = ParticipantVolumeService.STEP * 100;
	readonly volume = computed(() => {
		const identity = this.stream()?.participant?.identity;
		return identity ? (this.volumeService.volumes()[identity] ?? 1) : 1;
	});
	readonly volumePercent = computed(() => Math.round(this.volume() * 100));

	formatPercent(percent: number): string {
		return `${Math.round(percent)}%`;
	}

	setVolumePercent(percent: number | string) {
		const identity = this.stream()?.participant?.identity;

		if (identity) this.volumeService.setVolume(identity, Number(percent) / 100);
	}

	resetVolume() {
		const identity = this.stream()?.participant?.identity;

		if (identity) this.volumeService.resetVolume(identity);
	}

	/** comeet: the volume slider is being dragged (see {@link holdControlsWhileDragging}). */
	private sliderDragging = false;

	/**
	 * @ignore
	 * comeet: keeps the controls open while the volume slider is being dragged, also when the pointer strays
	 * off them, until the button is released.
	 */
	holdControlsWhileDragging() {
		this.sliderDragging = true;
		this.keepControlsVisible();

		const release = () => {
			document.removeEventListener('pointerup', release);
			document.removeEventListener('pointercancel', release);
			this.sliderDragging = false;
			this.releaseControls();
		};

		document.addEventListener('pointerup', release);
		document.addEventListener('pointercancel', release);
	}
	readonly stream = input<ParticipantStream | undefined>(undefined);

	readonly showParticipantName = this.libService.displayParticipantNameSignal;
	readonly showAudioDetection = this.libService.displayAudioDetectionSignal;
	readonly showVideoControls = this.libService.streamVideoControlsSignal;
	readonly mouseHovering = signal(false);

	/**
	 * Avatar poster descriptor for {@link VideoElementComponent}, derived from the participant
	 * stream. Computed (rather than an inline template literal) so its reference stays stable
	 * across change-detection cycles and only changes when the underlying state does.
	 */
	readonly avatarView = computed<AvatarView>(() => {
		const stream = this.stream();

		if (!stream) {
			return DEFAULT_AVATAR_VIEW;
		}

		return {
			show: stream.isCameraStream && (!stream.videoTrack?.track || !stream.participant.isCameraEnabled),
			name: stream.participant.name ?? '',
			color: stream.participant.colorProfile,
			isSpeaking: this.showAudioDetection() && stream.participant.isSpeaking && stream.isCameraStream,
			hasEncryptionError: stream.participant.hasEncryptionError
		};
	});

	/** The raised hand's place in the queue, shown on the camera tile only. */
	readonly handPosition = computed(() => {
		const stream = this.stream();

		return stream?.isCameraStream
			? this.participantService.handQueuePositions().get(stream.participant.identity)
			: undefined;
	});

	/** The participant's reaction while it is on screen, shown on the camera tile only. */
	readonly reaction = computed(() => {
		const stream = this.stream();

		return stream?.isCameraStream ? this.reactionsService.live().get(stream.participant.identity) : undefined;
	});

	protected readonly reactionNameKeys = REACTION_NAME_KEYS;

	/** comeet: whether the tile is large enough to read a subtitle on, kept up to date by {@link tileSizeEffect}. */
	private readonly fitsCaption = signal(false);

	/**
	 * comeet: the captions at the bottom of the meeting left this tile no room for its subtitle, which is shown
	 * there with them until the participant's subtitles are gone.
	 */
	private readonly captionCrowdedOut = signal(false);

	/** comeet: whose live subtitles this tile shows: its participant's, on a camera tile large enough to read them. */
	private readonly captionSpeaker = computed(() => {
		const stream = this.stream();

		return stream?.isCameraStream && this.fitsCaption() && !this.captionCrowdedOut()
			? stream.participant.identity
			: undefined;
	});

	private readonly captionCrowdedOutEffect = effect(() => {
		const stream = this.stream();

		if (!stream || !this.captionsService.tileCaptionBySpeaker().has(stream.participant.identity)) {
			this.captionCrowdedOut.set(false);
		}
	});

	/**
	 * comeet: the captions at the bottom of the meeting lie over the tiles, so while there are any, this tile's
	 * subtitle is kept clear of them: on every frame, since they grow with each word and tiles move and resize.
	 */
	private readonly captionClearanceEffect = effect((onCleanup) => {
		const bar = this.captionsService.captionBar();
		const tile = this.streamContainerQuery()?.nativeElement as HTMLElement | undefined;

		if (!bar || !tile) return;

		onCleanup(keepTileCaptionClear(tile, bar, () => this.captionCrowdedOut.set(true)));
	});

	/** comeet: the participant's latest subtitle, shown at the bottom of the tile. */
	readonly caption = computed(() => {
		const speaker = this.captionSpeaker();

		return speaker ? this.captionsService.tileCaptionBySpeaker().get(speaker) : undefined;
	});

	/** comeet: keeps this participant's subtitles out of the ones shown at the bottom of the meeting. */
	private readonly captionTileEffect = effect((onCleanup) => {
		const speaker = this.captionSpeaker();

		if (speaker) onCleanup(this.captionsService.showCaptionsOnTile(speaker));
	});

	/**
	 * @ignore
	 */
	hoveringTimeout: ReturnType<typeof setTimeout> | undefined;
	/** True while the pointer is over the video controls; suppresses the auto-hide timer. */
	private isOverControls = false;

	/**
	 * @ignore
	 */
	readonly streamContainerQuery = viewChild('streamContainer', { read: ElementRef });

	private readonly HOVER_TIMEOUT = 2000;

	/** comeet: follows the tile's size, which changes with the layout (screen share, more participants, panels). */
	private readonly tileSizeEffect = effect((onCleanup) => {
		const element = this.streamContainerQuery()?.nativeElement as HTMLElement | undefined;

		if (!element) return;

		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			this.fitsCaption.set(width >= MIN_CAPTION_TILE_WIDTH && height >= MIN_CAPTION_TILE_HEIGHT);
		});
		observer.observe(element);
		onCleanup(() => observer.disconnect());
	});

	/** Element the native mousemove listener is currently attached to (the @if recreates it). */
	private hoverBoundElement: HTMLElement | undefined;
	private readonly onContainerMouseMove = () => {
		// comeet: no preventDefault, it would cancel dragging the volume slider (a native range input) in the controls.
		this.revealControls();
	};

	/**
	 * Reveals the controls on pointer movement over the stream. Bound as a native listener rather
	 * than a template (mousemove) binding: mousemove fires at pointer rate and every template
	 * listener schedules a change-detection tick, while revealControls() only notifies when the
	 * mouseHovering signal actually flips.
	 */
	private readonly hoverListenerEffect = effect(() => {
		const element = this.streamContainerQuery()?.nativeElement as HTMLElement | undefined;

		if (element === this.hoverBoundElement) return;

		this.hoverBoundElement?.removeEventListener('mousemove', this.onContainerMouseMove);
		this.hoverBoundElement = element;
		element?.addEventListener('mousemove', this.onContainerMouseMove);
	});

	ngOnDestroy() {
		if (this.hoveringTimeout) {
			clearTimeout(this.hoveringTimeout);
		}

		this.hoverBoundElement?.removeEventListener('mousemove', this.onContainerMouseMove);
	}

	/**
	 * @ignore
	 */
	toggleVideoPinned() {
		const stream = this.stream();

		if (stream?.participant) {
			// streamId (not videoTrack.trackSid) so pinning also works on avatar-only tiles.
			if (stream.participant.isLocal && stream.isFloating) {
				this.streamLayoutService.toggleStreamFloating(stream.streamId);
			}

			this.streamLayoutService.toggleStreamPinned(stream.streamId);
		}

		this.layoutService.update();
	}

	/**
	 * @ignore
	 */
	toggleFloat() {
		const stream = this.stream();

		if (stream?.participant && stream.participant.isLocal) {
			this.participantService.setLocalCameraFloating(!stream.isFloating);
			this.layoutService.update();
		}
	}

	toggleMuteForcibly() {
		const stream = this.stream();

		if (stream?.participant) {
			this.participantService.setRemoteMutedForcibly(
				stream.participant.sid,
				!stream.isMutedForcibly,
				stream.source
			);
		}
	}

	/**
	 * @ignore
	 * Pins the controls open while the pointer rests on them (clicking, hovering), so they don't
	 * vanish mid-interaction. The auto-hide timer stays disarmed until {@link releaseControls}.
	 */
	keepControlsVisible() {
		this.isOverControls = true;
		this.revealControls();
	}

	/**
	 * @ignore
	 * Re-arms the auto-hide timer once the pointer leaves the controls.
	 */
	releaseControls() {
		if (this.sliderDragging) return;

		this.isOverControls = false;
		this.scheduleAutoHideControls();
	}

	/** Shows the controls and (re)arms the auto-hide timer, unless the pointer is parked on them. */
	private revealControls() {
		this.mouseHovering.set(true);
		this.scheduleAutoHideControls();
	}

	/**
	 * Arms the auto-hide timer, replacing any pending one. No-ops while the pointer rests on the
	 * controls so they remain visible until the pointer leaves.
	 */
	private scheduleAutoHideControls() {
		clearTimeout(this.hoveringTimeout);

		if (this.isOverControls) {
			return;
		}

		this.hoveringTimeout = setTimeout(() => this.mouseHovering.set(false), this.HOVER_TIMEOUT);
	}
}
