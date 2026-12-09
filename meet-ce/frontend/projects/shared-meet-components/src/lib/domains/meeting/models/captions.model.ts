/**
 * Represents a single caption entry with participant information
 */
export interface Caption {
	/**
	 * Unique identifier for the caption
	 */
	id: string;

	/**
	 * Participant's identity (unique identifier)
	 */
	participantIdentity: string;

	/**
	 * Participant's display name
	 */
	participantName: string;

	/**
	 * Participant's color profile for visual representation
	 */
	participantColor: string;

	/**
	 * The transcribed text content
	 */
	text: string;

	/**
	 * Whether this is a final transcription or interim
	 */
	isFinal: boolean;

	/**
	 * The track ID being transcribed
	 */
	trackId: string;

	/**
	 * Timestamp when the caption was created
	 */
	timestamp: number;
}

/**
 * comeet: an utterance in the transcript of the meeting (the subtitles panel). Its text is updated in place while it
 * is being spoken, until its final text arrives.
 */
export interface TranscriptEntry {
	id: string;
	participantIdentity: string;
	participantName: string;
	participantColor: string;
	text: string;
	isFinal: boolean;
	/** When the utterance's first words arrived. */
	timestamp: number;
}

/** comeet: the panel type of the transcript panel, toggled through the `PanelService` like the built-in panels. */
export const TRANSCRIPT_PANEL = 'transcript';

/**
 * Configuration options for the captions display
 */
export interface CaptionsConfig {
	/**
	 * Maximum number of captions to display simultaneously
	 * @default 3
	 */
	maxVisibleCaptions?: number;

	/**
	 * Time in milliseconds before a final caption auto-expires
	 * @default 5000
	 */
	finalCaptionDuration?: number;

	/**
	 * Time in milliseconds before an interim caption auto-expires
	 * @default 3000
	 */
	interimCaptionDuration?: number;

	/**
	 * Whether to show interim transcriptions (partial results)
	 * @default true
	 */
	showInterimTranscriptions?: boolean;

	/**
	 * comeet: whether joining a room may automatically enable subtitles according to the user's saved preference
	 * (false in rooms where captions are disabled by configuration or E2EE).
	 * @default true
	 */
	autoEnable?: boolean;
}

/**
 * comeet: what a participant announces on the `captions` topic. The captions are transcribed in each participant's
 * browser while someone shows subtitles, and sent only to the participants showing them.
 */
export interface CaptionsSignalPayload {
	/** Whether the sender shows subtitles. */
	reading: boolean;
	/** Sent by a participant who just joined: the ones showing subtitles answer with `reading: true`. */
	askWhoReads?: boolean;
}
