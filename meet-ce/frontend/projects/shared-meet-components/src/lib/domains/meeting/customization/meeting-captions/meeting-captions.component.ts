import {
	Component,
	computed,
	effect,
	ElementRef,
	inject,
	input,
	signal,
	untracked,
	viewChild,
	viewChildren
} from '@angular/core';
import { TranslatePipe } from '../../../../shared/pipes/translate.pipe';
import type { TranslateParams } from '../../../../shared/services/i18n/translate.service';
import type { LiveTranscriptionState } from '../../live-transcription/live-transcription.model';
import { Caption } from '../../models/captions.model';
import { MeetingCaptionsService } from '../../services/meeting-captions.service';

/** comeet: a line under the captions while the transcription of the local microphone is starting. */
interface TranscriptionStatusLine {
	key: string;
	params?: TranslateParams;
}

@Component({
	selector: 'ov-meeting-captions',
	imports: [TranslatePipe],
	templateUrl: './meeting-captions.component.html',
	styleUrl: './meeting-captions.component.scss'
})
export class MeetingCaptionsComponent {
	// Reactive caption data from service
	// comeet: only the captions no video tile shows (no tile on screen, a tile too small or a shared screen).
	captions = input<Caption[]>([]);
	/** comeet: what the transcription of the local microphone is doing. */
	transcriptionState = input<LiveTranscriptionState>({ phase: 'off' });

	/**
	 * comeet: a brief note while the local transcription starts. Anything else about it (processor mode, microphone
	 * off, errors) is in the subtitle generation settings, to keep the meeting view clear.
	 */
	protected readonly transcriptionStatus = computed<TranscriptionStatusLine | null>(() => {
		const state = this.transcriptionState();

		if (state.phase === 'downloading' && state.totalBytes > 0) {
			return {
				key: 'CAPTIONS.PREPARING_PERCENT',
				params: { percent: Math.floor((100 * state.loadedBytes) / state.totalBytes) }
			};
		}

		return state.phase === 'downloading' || state.phase === 'loading' ? { key: 'CAPTIONS.PREPARING' } : null;
	});

	private readonly captionsService = inject(MeetingCaptionsService);
	private readonly container = viewChild.required<ElementRef<HTMLElement>>('container');

	/** comeet: while anything is shown here, the video tiles keep their own captions clear of it. */
	private readonly captionBarEffect = effect((onCleanup) => {
		if (!this.captions().length && !this.transcriptionStatus()) return;

		const element = this.container().nativeElement;

		this.captionsService.captionBar.set(element);
		onCleanup(() => {
			if (this.captionsService.captionBar() === element) this.captionsService.captionBar.set(null);
		});
	});

	// Track animation state for each caption
	captionAnimationState = signal<Map<string, 'entering' | 'active' | 'leaving'>>(new Map());

	// ViewChildren to access caption text containers for auto-scroll
	readonly captionTextContainers = viewChildren<ElementRef<HTMLDivElement>>('captionTextContainer');

	constructor() {
		// Monitor caption changes and update animation states
		effect(() => {
			const currentCaptions = this.captions();

			// Use untracked to read current state without subscribing to it
			const animationStates = new Map(untracked(() => this.captionAnimationState()));

			// Mark new captions as entering
			currentCaptions.forEach((caption) => {
				if (!animationStates.has(caption.id)) {
					animationStates.set(caption.id, 'entering');
					// Transition to active after a brief delay
					setTimeout(() => {
						// Use untracked to avoid triggering the effect again
						const states = new Map(untracked(() => this.captionAnimationState()));
						states.set(caption.id, 'active');
						this.captionAnimationState.set(states);
					}, 50);
				}
			});

			// Remove states for captions that no longer exist
			const currentIds = new Set(currentCaptions.map((c) => c.id));
			animationStates.forEach((_, id) => {
				if (!currentIds.has(id)) {
					animationStates.delete(id);
				}
			});

			this.captionAnimationState.set(animationStates);

			// Auto-scroll to bottom of each caption after captions update
			this.scrollCaptionsToBottom();
		});
	}

	/**
	 * Gets the CSS classes for a caption based on its state.
	 *
	 * @param caption The caption item
	 * @returns CSS class string
	 */
	protected getCaptionClasses(caption: Caption): string {
		const classes: string[] = ['caption-item'];

		// Add final/interim class
		classes.push(caption.isFinal ? 'caption-final' : 'caption-interim');

		// Add animation state class
		const animationState = this.captionAnimationState().get(caption.id);

		if (animationState) {
			classes.push(`caption-${animationState}`);
		}

		return classes.join(' ');
	}

	/**
	 * Scrolls all caption text containers to the bottom to show the most recent text.
	 * Called automatically when captions are updated.
	 */
	private scrollCaptionsToBottom(): void {
		// Use setTimeout to ensure DOM has updated
		setTimeout(() => {
			const captionTextContainers = this.captionTextContainers();

			if (captionTextContainers) {
				captionTextContainers.forEach((container: ElementRef<HTMLDivElement>) => {
					const element = container.nativeElement;
					element.scrollTop = element.scrollHeight;
				});
			}
		}, 20);
	}
}
