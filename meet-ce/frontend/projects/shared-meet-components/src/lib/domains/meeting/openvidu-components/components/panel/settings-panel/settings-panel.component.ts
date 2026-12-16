import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, linkedSignal, OnDestroy, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSliderModule } from '@angular/material/slider';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { LanguageService } from '../../../../../../shared/services/i18n/language.service';
import type { TranslateParams } from '../../../../../../shared/services/i18n/translate.service';
import { MeetingMaterialSymbol } from '../../../../icons/meeting-material-symbols';
import { MeetingCaptionsService } from '../../../../services/meeting-captions.service';
import { MeetingContextService } from '../../../../services/meeting-context.service';
import { CustomDevice } from '../../../models/device.model';
import { LangOption } from '../../../models/lang.model';
import { PanelSettingsOptions, PanelType } from '../../../models/panel.model';
import { TranslatePipe } from '../../../pipes/translate.pipe';
import { MeetingUiConfigService } from '../../../services/config/meeting-ui-config.service';
import { PanelService } from '../../../services/panel/panel.service';
import { ParticipantService } from '../../../services/participant/participant.service';
import { TemplateRegistryService } from '../../../services/template/template-registry.service';
import { ParticipantAvatarComponent } from '../../participant-avatar/participant-avatar.component';
import { AudioVideoSettingsComponent } from '../../settings/audio-video-settings/audio-video-settings.component';
import { LangSelectorComponent } from '../../settings/lang-selector/lang-selector.component';
import { ThemeSelectorComponent } from '../../settings/theme-selector/theme-selector.component';
import {
	SpatialAudioOptionsComponent,
	SpatialAudioSelectorComponent
} from '../../settings/spatial-audio-selector/spatial-audio-selector.component';
import { HoldMusicService } from '../../../services/hold-music/hold-music.service';
import {
	AudioTrackProcessorService,
	NOISE_SUPPRESSION_STRENGTHS
} from '../../../services/track-processor/audio-track-processor.service';

/** comeet: the microphone test stops recording on its own after this many seconds. */
const MIC_TEST_MAX_S = 60;
const MEGABYTE = 1_000_000;

/** comeet: what the subtitle generation of this browser is doing, as a translated line. */
interface SubtitleStatusLine {
	key: string;
	params?: TranslateParams;
	error?: boolean;
}

interface SettingsTab {
	option: PanelSettingsOptions;
	icon: MeetingMaterialSymbol;
	labelKey: string;
}

/**
 * @internal
 */
@Component({
	selector: 'ov-settings-panel',
	imports: [
		MatButtonModule,
		MatIconModule,
		MatSliderModule,
		MatSlideToggleModule,
		MatTooltipModule,
		NgTemplateOutlet,
		TranslatePipe,
		ParticipantAvatarComponent,
		LangSelectorComponent,
		ThemeSelectorComponent,
		SpatialAudioSelectorComponent,
		SpatialAudioOptionsComponent,
		AudioVideoSettingsComponent
	],
	templateUrl: './settings-panel.component.html',
	styleUrls: ['../panel.component.scss', './settings-panel.component.scss']
})
export class SettingsPanelComponent implements OnDestroy {
	onVideoEnabledChanged = output<boolean>();
	onVideoDeviceChanged = output<CustomDevice>();
	onAudioEnabledChanged = output<boolean>();
	onAudioDeviceChanged = output<CustomDevice>();
	onLangChanged = output<LangOption>();

	private readonly panelService = inject(PanelService);
	private readonly libService = inject(MeetingUiConfigService);

	readonly settingsOptions = PanelSettingsOptions;
	readonly showCameraControls = this.libService.showCameraControlsSignal;
	readonly showMicrophoneControls = this.libService.showMicrophoneControlsSignal;
	readonly showThemeSelector = this.libService.showThemeSelectorSignal;
	readonly langSelectorVisible = inject(LanguageService).selectorVisible;
	readonly layoutTemplate = inject(TemplateRegistryService).settingsPanelLayout;
	readonly localParticipant = inject(ParticipantService).localParticipant;

	protected readonly holdMusic = inject(HoldMusicService);
	protected readonly noiseSuppression = inject(AudioTrackProcessorService);
	/** comeet: the noise suppression strength slider steps through these attenuation limits (dB). */
	protected readonly noiseStrengths = NOISE_SUPPRESSION_STRENGTHS;
	protected readonly noiseStrengthIndex = computed(() =>
		Math.max(0, (this.noiseStrengths as readonly number[]).indexOf(this.noiseSuppression.strength()))
	);
	/** null for the strongest step (no limit), which the template labels "Max". */
	protected readonly noiseStrengthLabel = computed(() => {
		const db = this.noiseSuppression.strength();
		return db >= 100 ? null : `${db} dB`;
	});

	/** comeet: subtitle generation, offered in rooms with captions. */
	protected readonly subtitles = inject(MeetingCaptionsService);
	private readonly meetingContext = inject(MeetingContextService);
	protected readonly showSubtitleSettings = computed(() => this.meetingContext.meetingUI().showCaptionsControls);
	protected readonly subtitleStatus = computed<SubtitleStatusLine>(() => {
		if (!this.subtitles.generationEnabled()) return { key: 'PANEL.SETTINGS.SUBTITLE_STATUS_DISABLED' };

		const state = this.subtitles.transcriptionState();

		switch (state.phase) {
			case 'off':
				return { key: 'PANEL.SETTINGS.SUBTITLE_STATUS_PREPARING' };
			case 'downloading':
				return state.totalBytes > 0
					? {
							key: 'PANEL.SETTINGS.SUBTITLE_STATUS_DOWNLOADING',
							params: {
								percent: Math.floor((100 * state.loadedBytes) / state.totalBytes),
								total: Math.round(state.totalBytes / MEGABYTE)
							}
						}
					: { key: 'PANEL.SETTINGS.SUBTITLE_STATUS_PREPARING' };
			case 'loading':
				return { key: 'PANEL.SETTINGS.SUBTITLE_STATUS_LOADING' };
			case 'running':
				if (!this.subtitles.isMicrophoneTranscribed())
					return { key: 'PANEL.SETTINGS.SUBTITLE_STATUS_MICROPHONE_OFF' };

				return {
					key:
						state.device === 'webgpu'
							? 'PANEL.SETTINGS.SUBTITLE_STATUS_GPU'
							: 'PANEL.SETTINGS.SUBTITLE_STATUS_CPU'
				};
			case 'unsupported':
				return { key: 'PANEL.SETTINGS.SUBTITLE_STATUS_UNSUPPORTED', error: true };
			case 'failed':
				return { key: 'PANEL.SETTINGS.SUBTITLE_STATUS_FAILED', error: true };
		}
	});

	protected setNoiseStrength(index: number | string): void {
		const db = this.noiseStrengths[Number(index)];

		if (db !== undefined) this.noiseSuppression.setStrength(db);
	}

	/** comeet: microphone test, records what the others hear until Stop (at most {@link MIC_TEST_MAX_S}) and plays it back. */
	protected readonly micTestRecording = signal(false);
	protected readonly micTestElapsed = signal(0);
	protected readonly micTestElapsedLabel = computed(() => {
		const s = this.micTestElapsed();
		return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
	});
	protected readonly micTestUrl = signal<string | null>(null);
	/** Translation key of the last error. */
	protected readonly micTestError = signal<string | null>(null);
	private micTestRecorder?: MediaRecorder;
	private micTestTimer?: ReturnType<typeof setInterval>;

	protected startMicTest(): void {
		this.micTestError.set(null);
		const track = this.noiseSuppression.sentMicrophoneTrack();

		if (!track) {
			this.micTestError.set('PANEL.SETTINGS.MIC_TEST_NO_MIC');
			return;
		}

		if (typeof MediaRecorder === 'undefined') {
			this.micTestError.set('PANEL.SETTINGS.MIC_TEST_UNSUPPORTED');
			return;
		}

		this.clearMicTestUrl();
		const chunks: Blob[] = [];
		let recorder: MediaRecorder;

		try {
			recorder = new MediaRecorder(new MediaStream([track]));
		} catch {
			this.micTestError.set('PANEL.SETTINGS.MIC_TEST_UNSUPPORTED');
			return;
		}

		recorder.ondataavailable = ({ data }) => data.size && chunks.push(data);

		// Also fires when the track ends mid-recording (microphone switched off, noise suppression toggled).
		recorder.onstop = () => {
			this.endMicTestTimer();
			this.micTestRecording.set(false);

			if (this.micTestRecorder !== recorder) return; // component destroyed or a newer recording

			this.micTestRecorder = undefined;

			if (chunks.length) this.micTestUrl.set(URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType })));
		};

		this.micTestRecorder = recorder;
		recorder.start(250);
		this.micTestElapsed.set(0);
		this.micTestRecording.set(true);
		this.micTestTimer = setInterval(() => {
			this.micTestElapsed.update((s) => s + 1);

			if (this.micTestElapsed() >= MIC_TEST_MAX_S) this.stopMicTest();
		}, 1000);
	}

	protected stopMicTest(): void {
		if (this.micTestRecorder?.state === 'recording') this.micTestRecorder.stop();
	}

	private endMicTestTimer(): void {
		clearInterval(this.micTestTimer);
		this.micTestTimer = undefined;
	}

	private clearMicTestUrl(): void {
		const url = this.micTestUrl();

		if (url) URL.revokeObjectURL(url);

		this.micTestUrl.set(null);
	}

	ngOnDestroy(): void {
		const recorder = this.micTestRecorder;
		this.micTestRecorder = undefined;

		if (recorder?.state === 'recording') recorder.stop();

		this.endMicTestTimer();
		this.clearMicTestUrl();
	}

	readonly tabs = computed<SettingsTab[]>(() => {
		const tabs: SettingsTab[] = [];

		if (this.showCameraControls() || this.showMicrophoneControls()) {
			tabs.push({
				option: PanelSettingsOptions.AUDIO_VIDEO,
				icon: 'videocam',
				labelKey: 'PANEL.SETTINGS.AUDIO_VIDEO'
			});
		}

		if (this.layoutTemplate()) {
			tabs.push({ option: PanelSettingsOptions.LAYOUT, icon: 'browse', labelKey: 'PANEL.SETTINGS.LAYOUT' });
		}

		tabs.push({
			option: PanelSettingsOptions.GENERAL,
			icon: 'manage_accounts',
			labelKey: 'PANEL.SETTINGS.GENERAL'
		});
		return tabs;
	});

	private readonly requestedOption = linkedSignal(() => {
		const panel = this.panelService.panelOpened();
		return panel.panelType === PanelType.SETTINGS ? panel.subOptionType : undefined;
	});

	readonly selectedOption = computed(() => {
		const tabs = this.tabs();
		return tabs.find((tab) => tab.option === this.requestedOption())?.option ?? tabs[0].option;
	});

	select(option: PanelSettingsOptions) {
		this.requestedOption.set(option);
	}

	close() {
		this.panelService.togglePanel(PanelType.SETTINGS);
	}
}
