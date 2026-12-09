/**
 * @internal
 */

export enum DataTopic {
	CHAT = 'chat',
	RECORDING_STARTED = 'recordingStarted',
	/** comeet: emoji reactions, sent by participants as a text stream. */
	REACTION = 'reaction',
	/** comeet: whether a participant shows subtitles, so the others transcribe and send them their speech. */
	CAPTIONS = 'captions'
}
