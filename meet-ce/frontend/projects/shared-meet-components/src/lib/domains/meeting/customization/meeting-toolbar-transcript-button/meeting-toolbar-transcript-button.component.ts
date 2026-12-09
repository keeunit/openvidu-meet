import { Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslatePipe } from '../../../../shared/pipes/translate.pipe';
import { TRANSCRIPT_PANEL } from '../../models/captions.model';
import { PanelService, ViewportService } from '../../openvidu-components';
import { MeetingCaptionsService } from '../../services/meeting-captions.service';
import { MeetingContextService } from '../../services/meeting-context.service';

/**
 * comeet: opens and closes the transcript panel, next to the chat and participants buttons. In the compact toolbar
 * it is an item of their collapsed menu.
 */
@Component({
	selector: 'ov-meeting-toolbar-transcript-button',
	templateUrl: './meeting-toolbar-transcript-button.component.html',
	styleUrl: './meeting-toolbar-transcript-button.component.scss',
	imports: [MatButtonModule, MatIconModule, MatMenuModule, MatTooltipModule, TranslatePipe]
})
export class MeetingToolbarTranscriptButtonComponent {
	private readonly meetingContextService = inject(MeetingContextService);
	private readonly panelService = inject(PanelService);

	/** Shown in rooms with captions, unless an admin disabled them. */
	protected readonly showButton = computed(
		() =>
			this.meetingContextService.meetingUI().showCaptionsControls &&
			!this.meetingContextService.meetingUI().showCaptionsControlsDisabled
	);
	protected readonly isCompactToolbar = inject(ViewportService).isCompactToolbar;
	protected readonly isOpen = inject(MeetingCaptionsService).isTranscriptPanelOpen;

	protected toggle(): void {
		this.panelService.togglePanel(TRANSCRIPT_PANEL);
	}
}
