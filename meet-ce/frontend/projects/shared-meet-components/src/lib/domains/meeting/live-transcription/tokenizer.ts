// comeet: adapted from rjwittams/earshot (Apache-2.0), src/tokenizer.ts.
//
// Decoding: "▁" -> space, <0xXX> byte fallback, special tokens skipped. comeet adds encoding, for the conversation
// the model is given as context: the model's own BPE (NFKC, "▁" for spaces, the merges in their trained order, bytes
// for characters outside the vocabulary).

/** The `assets/transcription/tokenizer.json` asset. */
export interface TokenizerJson {
	vocab: string[];
	special: number[];
	ids: Record<string, number>;
	/** The BPE merges in the order they were trained, as pairs of token ids: left, right, left, right, ... */
	merges: number[];
}

const BYTE_TOKEN = /^<0x([0-9A-Fa-f]{2})>$/;

export class Tokenizer {
	private readonly vocab: string[];
	private readonly special: Set<number>;
	private readonly ids: Record<string, number>;
	private readonly mergePairs: number[];
	private pieces?: Map<string, number>;
	private merges?: Map<number, { rank: number; merged: number }>;
	private readonly encoder = new TextEncoder();
	private readonly decoder = new TextDecoder();

	constructor({ vocab, special, ids, merges }: TokenizerJson) {
		this.vocab = vocab;
		this.special = new Set(special);
		this.ids = ids;
		this.mergePairs = merges;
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

	/** The token ids of a text, as the model's tokenizer gives them (without special tokens). */
	encode(text: string): number[] {
		const normalized = text.normalize('NFKC').replace(/\s/g, ' ');

		if (!normalized) return [];

		const { pieces, merges } = this.encodingTables();
		const tokens: number[] = [];

		for (const character of `▁${normalized.replaceAll(' ', '▁')}`) {
			const id = pieces.get(character);

			if (id !== undefined) tokens.push(id);
			else for (const byte of this.encoder.encode(character)) tokens.push(pieces.get(byteToken(byte))!);
		}

		for (;;) {
			let best: { rank: number; merged: number } | undefined;
			let left = 0;
			let right = 0;

			for (let index = 0; index + 1 < tokens.length; index++) {
				const merge = merges.get(pairKey(tokens[index], tokens[index + 1]));

				if (merge && (!best || merge.rank < best.rank)) {
					best = merge;
					left = tokens[index];
					right = tokens[index + 1];
				}
			}

			if (!best) return tokens;

			let kept = 0;

			for (let index = 0; index < tokens.length; index++) {
				const isPair = index + 1 < tokens.length && tokens[index] === left && tokens[index + 1] === right;
				tokens[kept++] = isPair ? best.merged : tokens[index];

				if (isPair) index++;
			}

			tokens.length = kept;
		}
	}

	/** Built on the first encode(): a browser that never gives the model context doesn't pay for them. */
	private encodingTables(): { pieces: Map<string, number>; merges: Map<number, { rank: number; merged: number }> } {
		if (!this.pieces || !this.merges) {
			const pieces = new Map(this.vocab.map((piece, id) => [piece, id]));
			const merges = new Map<number, { rank: number; merged: number }>();

			for (let rank = 0; rank * 2 < this.mergePairs.length; rank++) {
				const left = this.mergePairs[rank * 2];
				const right = this.mergePairs[rank * 2 + 1];
				merges.set(pairKey(left, right), { rank, merged: pieces.get(this.vocab[left] + this.vocab[right])! });
			}

			this.pieces = pieces;
			this.merges = merges;
		}

		return { pieces: this.pieces, merges: this.merges };
	}
}

const pairKey = (left: number, right: number): number => left * 65536 + right;
const byteToken = (byte: number): string => `<0x${byte.toString(16).toUpperCase().padStart(2, '0')}>`;
