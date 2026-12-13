import { Tokenizer } from './tokenizer';

const VOCAB = ['<|x|>', '▁', 'a', 'b', 'ab', '▁ab', '▁a', '<0xC3>', '<0xA9>'];
const id = (piece: string) => VOCAB.indexOf(piece);
const tokenizer = (merges: [string, string][]) =>
	new Tokenizer({
		vocab: VOCAB,
		special: [0],
		ids: { '<|x|>': 0 },
		merges: merges.flatMap(([l, r]) => [id(l), id(r)])
	});

describe('Tokenizer', () => {
	it('encodes with the merges in the order they were trained', () => {
		const abFirst = tokenizer([
			['a', 'b'],
			['▁', 'ab'],
			['▁', 'a']
		]);
		const aFirst = tokenizer([
			['▁', 'a'],
			['a', 'b'],
			['▁', 'ab']
		]);

		expect(abFirst.encode('a ab')).toEqual([id('▁a'), id('▁ab')]);
		expect(aFirst.encode('a ab')).toEqual([id('▁a'), id('▁a'), id('b')]);
	});

	it('spells a character outside the vocabulary as its bytes, and reads it back', () => {
		const bytes = tokenizer([]).encode('é');

		expect(bytes).toEqual([id('▁'), id('<0xC3>'), id('<0xA9>')]);
		expect(tokenizer([]).decode(bytes)).toBe('é');
	});

	it('encodes nothing as no tokens and any whitespace as a space', () => {
		expect(tokenizer([]).encode('')).toEqual([]);
		expect(tokenizer([]).encode('a\nb')).toEqual([id('▁'), id('a'), id('▁'), id('b')]);
	});
});
