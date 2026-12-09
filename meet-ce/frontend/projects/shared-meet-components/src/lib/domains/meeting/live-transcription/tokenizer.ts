// comeet: adapted from rjwittams/earshot (Apache-2.0), src/tokenizer.ts.
//
// Minimal decode-only tokenizer: "▁" -> space, <0xXX> byte fallback, special tokens skipped.

/** The `assets/transcription/tokenizer.json` asset. */
export interface TokenizerJson {
	vocab: string[];
	special: number[];
	ids: Record<string, number>;
}

const BYTE_TOKEN = /^<0x([0-9A-Fa-f]{2})>$/;

export class Tokenizer {
	private readonly vocab: string[];
	private readonly special: Set<number>;
	private readonly ids: Record<string, number>;
	private readonly encoder = new TextEncoder();
	private readonly decoder = new TextDecoder();

	constructor({ vocab, special, ids }: TokenizerJson) {
		this.vocab = vocab;
		this.special = new Set(special);
		this.ids = ids;
	}

	id(token: string): number {
		const id = this.ids[token];

		if (id === undefined) throw new Error(`unknown token ${token}`);

		return id;
	}

	decode(tokens: Iterable<number>): string {
		const bytes: number[] = [];

		for (const token of tokens) {
			if (this.special.has(token)) continue;

			const piece = this.vocab[token];
			const byte = BYTE_TOKEN.exec(piece);

			if (byte) bytes.push(parseInt(byte[1], 16));
			else bytes.push(...this.encoder.encode(piece.replaceAll('▁', ' ')));
		}

		const text = this.decoder.decode(new Uint8Array(bytes));
		return text.startsWith(' ') ? text.slice(1) : text;
	}
}
