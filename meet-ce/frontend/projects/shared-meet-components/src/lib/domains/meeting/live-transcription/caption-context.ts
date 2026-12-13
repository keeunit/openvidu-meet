// comeet: the conversation before an utterance, written the way the tuned caption model was trained to read it
// (asr-tune's ctx.py): the last utterances of the meeting as "Name: text", oldest first, then the name of the
// participant about to be transcribed. With it the model hears a short answer as an answer to what was just said.

const MAX_UTTERANCES = 6;
const MAX_WORDS = 60;

const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);

/** The name the model knows a participant by: the first word of their display name. */
export const speakerName = (displayName: string): string => words(displayName)[0] ?? '';

export class CaptionContext {
	private utterances: { speaker: string; words: string[] }[] = [];

	/** A finished utterance of anyone in the meeting, in the order they are heard. */
	add(speaker: string, text: string): void {
		const said = words(text);

		if (!said.length) return;

		this.utterances = [...this.utterances.slice(1 - MAX_UTTERANCES), { speaker, words: said }];
	}

	/** The context for the next utterance of `speaker`: empty while nothing was said yet. */
	before(speaker: string): string {
		const parts: string[] = [];
		let count = 0;

		for (const utterance of [...this.utterances].reverse()) {
			if (count + utterance.words.length > MAX_WORDS) break;

			count += utterance.words.length;
			parts.unshift(`${utterance.speaker}: ${utterance.words.join(' ')}`);
		}

		return parts.length ? `${parts.join(' ')} ${speaker}:` : '';
	}
}
