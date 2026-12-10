import { Component, computed, DestroyRef, inject, input } from '@angular/core';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslatePipe } from '../../pipes/translate.pipe';
import { ComeetPresenceService } from '../../services/comeet-presence.service';

/** Shown as avatars; the rest are counted ("+2"). */
const MAX_AVATARS = { compact: 3, full: 8 };

/** First letters of the first and last word of a name ("Ana Maria Alves" → "AA"). */
export function comeetInitials(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);

	if (!words.length) return '?';

	const first = [...words[0]][0];
	const last = words.length > 1 ? [...words[words.length - 1]][0] : '';
	return (first + last).toUpperCase();
}

/**
 * comeet: who is in a room right now. `compact` (room list): avatars and names on one line, nothing
 * when the room is empty. Otherwise (join screen): a labelled block that also says when nobody is in.
 */
@Component({
	selector: 'ov-comeet-room-presence',
	imports: [MatTooltipModule, TranslatePipe],
	template: `
		@if (people().length) {
			<div
				class="presence"
				[class.compact]="compact()"
				[matTooltip]="compact() ? names() : ''"
				[attr.id]="'presence-' + roomId()"
			>
				<span class="live-dot" aria-hidden="true"></span>
				@if (!compact()) {
					<span class="heading">{{ 'COMEET_PRESENCE.IN_ROOM' | translate }}</span>
				}
				<span class="avatars" aria-hidden="true">
					@for (p of shown(); track p.id) {
						<span class="avatar">{{ initials(p.name) }}</span>
					}
					@if (hidden()) {
						<span class="avatar more">+{{ hidden() }}</span>
					}
				</span>
				<span class="names">{{ names() }}</span>
			</div>
		} @else if (!compact() && presence.loaded()) {
			<div class="presence empty" [attr.id]="'presence-' + roomId()">
				<span class="live-dot idle" aria-hidden="true"></span>
				<span class="heading">{{ 'COMEET_PRESENCE.EMPTY' | translate }}</span>
			</div>
		}
	`,
	styles: `
		:host {
			display: block;
			min-width: 0;
		}
		.presence {
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			gap: 6px 8px;
			font-size: var(--ov-meet-font-size-sm, 14px);
			color: var(--ov-meet-text-secondary, inherit);
		}
		.presence.compact {
			flex-wrap: nowrap;
			margin-top: 6px;
			font-size: var(--ov-meet-font-size-xs, 12px);
		}
		.heading {
			font-weight: var(--ov-meet-font-weight-semibold, 600);
			color: var(--ov-meet-text-primary, inherit);
		}
		.live-dot {
			width: 8px;
			height: 8px;
			border-radius: 50%;
			flex: none;
			background: #22c55e;
			box-shadow: 0 0 0 3px color-mix(in srgb, #22c55e 25%, transparent);
		}
		.live-dot.idle {
			background: var(--ov-meet-text-secondary, #888);
			box-shadow: none;
		}
		.avatars {
			display: inline-flex;
			flex: none;
		}
		.avatar {
			width: 24px;
			height: 24px;
			border-radius: 50%;
			display: inline-flex;
			align-items: center;
			justify-content: center;
			font-size: 10px;
			font-weight: var(--ov-meet-font-weight-bold, 700);
			color: #fff;
			background: var(--ov-meet-color-primary, #5b5bd6);
			border: 2px solid var(--ov-meet-surface-color, #fff);
			margin-left: -6px;
		}
		.avatar:first-child {
			margin-left: 0;
		}
		.compact .avatar {
			width: 20px;
			height: 20px;
			font-size: 9px;
		}
		.avatar.more {
			background: var(--ov-meet-text-secondary, #888);
		}
		.names {
			min-width: 0;
		}
		.compact .names {
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
	`
})
export class ComeetRoomPresenceComponent {
	readonly roomId = input.required<string>();
	readonly compact = input(false);

	protected readonly presence = inject(ComeetPresenceService);

	protected readonly people = computed(() => this.presence.rooms()[this.roomId()] ?? []);
	protected readonly names = computed(() =>
		this.people()
			.map((p) => p.name)
			.join(', ')
	);
	private readonly maxAvatars = computed(() => (this.compact() ? MAX_AVATARS.compact : MAX_AVATARS.full));
	protected readonly shown = computed(() => this.people().slice(0, this.maxAvatars()));
	protected readonly hidden = computed(() => Math.max(0, this.people().length - this.maxAvatars()));
	protected readonly initials = comeetInitials;

	constructor() {
		this.presence.watch(inject(DestroyRef));
	}
}
