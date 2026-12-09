/** The icons the meeting code shows in the `material-symbols-outlined` font. */
export const MEETING_MATERIAL_SYMBOLS = [
	// comeet: graphic_eq, music_note, noise_control_off and spatial_audio (settings panel additions), transcribe
	// (transcript panel)
	'add_moderator',
	'add_reaction',
	'background_replace',
	'browse',
	'do_not_touch',
	'front_hand',
	'graphic_eq',
	'grid_view',
	'keep',
	'keep_off',
	'keyboard_arrow_up',
	'manage_accounts',
	'mic',
	'mic_off',
	'more_vert',
	'music_note',
	'noise_control_off',
	'person_remove',
	'pip',
	'remove_moderator',
	'screen_share',
	'spatial_audio',
	'stop_screen_share',
	'subtitles',
	'transcribe',
	'videocam',
	'videocam_off',
	'volume_off',
	'volume_up'
] as const;

export type MeetingMaterialSymbol = (typeof MEETING_MATERIAL_SYMBOLS)[number];
