import { SAMPLE_RATE } from './log-mel';
import { SampleClock } from './sample-clock';

describe('SampleClock', () => {
	const second = SAMPLE_RATE;

	it('times audio that arrives late, while the worker is busy, by the audio that arrived on time', () => {
		const clock = new SampleClock();

		expect(clock.advance(second, 10_000)).toBe(10_000);
		// The next second arrives three seconds late, the one after it on time again.
		expect(clock.advance(second, 14_000)).toBe(11_000);
		expect(clock.advance(second, 12_000 + 5)).toBe(12_000);
	});

	it('follows the microphone when it runs slower than the clock', () => {
		const clock = new SampleClock();
		let recordedAt = 0;

		// Each "second" of audio takes 1.01 s to arrive: after a minute the audio is 0.6 s behind its first estimate.
		for (let index = 1; index <= 60; index++) recordedAt = clock.advance(second, 10_000 + index * 1010);

		expect(10_000 + 60 * 1010 - recordedAt).toBeLessThan(320);
	});

	it('starts over after the microphone was off', () => {
		const clock = new SampleClock();
		clock.advance(second, 10_000);

		clock.reset();

		expect(clock.advance(second, 70_000)).toBe(70_000);
	});
});
