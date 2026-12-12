import { CaptionStats } from './caption-stats';

const run = (encoderMs: number, decoderMs: number, tokens = 5) => ({ text: '', encoderMs, decoderMs, tokens });

describe('CaptionStats', () => {
	it('sums a window and reports the real-time factor of its median and slowest runs', () => {
		let now = 1000;
		const stats = new CaptionStats(() => now);
		stats.add(2, run(100, 100), 200); // 0.1
		stats.add(4, run(300, 100), 400); // 0.1
		stats.add(1, run(200, 300), 500); // 0.5
		now = 61_000;

		expect(stats.take()).toEqual({
			windowMs: 60_000,
			runs: 3,
			audioSeconds: 7,
			computeMs: 1100,
			encoderMs: 600,
			decoderMs: 500,
			tokens: 15,
			maxMs: 500,
			p50Rtf: 0.1,
			p95Rtf: 0.5
		});
	});

	it('reports nothing for a window without transcriptions, and starts a new window on every take', () => {
		let now = 0;
		const stats = new CaptionStats(() => now);
		now = 30_000;
		expect(stats.take()).toBeNull();

		stats.add(1, run(10, 10), 20);
		now = 40_000;
		expect(stats.take()?.windowMs).toBe(10_000);
	});
});
