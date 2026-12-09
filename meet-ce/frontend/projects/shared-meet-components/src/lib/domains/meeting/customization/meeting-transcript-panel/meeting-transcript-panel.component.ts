import { DatePipe } from '@angular/common';
import {
	afterRenderEffect,
	Component,
	computed,
	ElementRef,
	inject,
	linkedSignal,
	untracked,
	viewChild
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslatePipe } from '../../../../shared/pipes/translate.pipe';
import { TRANSCRIPT_PANEL } from '../../models/captions.model';
import { PanelService } from '../../openvidu-components';
import { MeetingCaptionsService } from '../../services/meeting-captions.service';
import { MeetingContextService } from '../../services/meeting-context.service';

/** How far (px) from the bottom the list still counts as showing the latest words. */
const NEAR_BOTTOM = 48;
const MINUTE = 60_000;

/**
 * comeet: the transcript panel, listing everything said in the meeting since this participant received captions,
 * the utterances still being spoken included. Opening it receives the captions also while subtitles are hidden.
 */
@Component({
	selector: 'ov-meeting-transcript-panel',
	templateUrl: './meeting-transcript-panel.component.html',
	styleUrls: [
		'../../openvidu-components/components/panel/panel.component.scss',
		'./meeting-transcript-panel.component.scss'
	],
	imports: [DatePipe, MatButtonModule, MatIconModule, MatTooltipModule, TranslatePipe]
})
export class MeetingTranscriptPanelComponent {
	private readonly captionsService = inject(MeetingCaptionsService);
	private readonly meetingContextService = inject(MeetingContextService);
	private readonly panelService = inject(PanelService);

	protected readonly isOpen = this.captionsService.isTranscriptPanelOpen;
	protected readonly areSubtitlesShown = this.captionsService.areCaptionsEnabledByUser;
	protected readonly canShowSubtitles = computed(
		() =>
			this.meetingContextService.meetingUI().showCaptionsControls &&
			!this.meetingContextService.meetingUI().showCaptionsControlsDisabled
	);

	/** The utterances, each headed by its speaker and time unless it continues the previous one's. */
	protected readonly rows = computed(() =>
		this.captionsService.transcript().map((entry, index, entries) => {
			const previous = entries[index - 1];

			return {
				entry,
				showHeader:
					!previous ||
					previous.participantIdentity !== entry.participantIdentity ||
					Math.floor(previous.timestamp / MINUTE) !== Math.floor(entry.timestamp / MINUTE)
			};
		})
	);

	private readonly list = viewChild<ElementRef<HTMLElement>>('list');
	/** Whether the user scrolled up to read earlier words; the list is recreated, at the bottom, on each opening. */
	protected readonly isScrolledUp = linkedSignal({ source: this.list, computation: () => false });

	constructor() {
		// Follows the latest words, unless the user scrolled up to read earlier ones.
		afterRenderEffect(() => {
			this.rows();
			const list = this.list()?.nativeElement;

			if (!list || untracked(this.isScrolledUp)) return;

			list.scrollTop = list.scrollHeight;
		});
	}

	protected onScroll(list: HTMLElement): void {
		this.isScrolledUp.set(list.scrollHeight - list.scrollTop - list.clientHeight > NEAR_BOTTOM);
	}

	protected jumpToLatest(list: HTMLElement): void {
		list.scrollTop = list.scrollHeight;
	}

	protected showSubtitles(): void {
		void this.captionsService.enable();
	}

	protected close(): void {
		this.panelService.togglePanel(TRANSCRIPT_PANEL);
	}
}
