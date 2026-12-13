import { CaptionContext, speakerName } from './caption-context';

describe('CaptionContext', () => {
	it('is empty until something was said', () => {
		expect(new CaptionContext().before('Paul')).toBe('');
	});

	it('lists the utterances oldest first and ends with the next speaker', () => {
		const context = new CaptionContext();
		context.add('Stig', 'Do we need  FilePond?');
		context.add('Paul', ' ');
		context.add('Paul', 'Only for uploads.');

		expect(context.before('Stig')).toBe('Stig: Do we need FilePond? Paul: Only for uploads. Stig:');
	});

	it('keeps the six latest utterances', () => {
		const context = new CaptionContext();

		for (let turn = 1; turn <= 8; turn++) context.add('Paul', `turn ${turn}`);

		expect(context.before('Stig')).toBe(
			'Paul: turn 3 Paul: turn 4 Paul: turn 5 Paul: turn 6 Paul: turn 7 Paul: turn 8 Stig:'
		);
	});

	it('stops at the utterance that would take it past sixty words', () => {
		const context = new CaptionContext();
		context.add('Paul', 'old');
		context.add('Stig', Array(58).fill('long').join(' '));
		context.add('Paul', 'one two');

		expect(context.before('Stig')).toBe(`Stig: ${Array(58).fill('long').join(' ')} Paul: one two Stig:`);
	});

	it('names a participant by the first word of their display name', () => {
		expect(speakerName(' Łukasz  Example ')).toBe('Łukasz');
	});
});
