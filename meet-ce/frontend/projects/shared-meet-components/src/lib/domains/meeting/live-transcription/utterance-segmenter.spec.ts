import { SAMPLE_RATE } from './log-mel';
import { CPU_PROFILE, GPU_PROFILE, SegmentText, SegmenterProfile, UtteranceSegmenter } from './utterance-segmenter';

/** Fed the way the capture worklet delivers it (2048 samples at 48 kHz, ~43 ms), resampled to 16 kHz. */
const CHUNK = 683;

const tone = (seconds: number, amplitude: number) =>
	Float32Array.from(
		{ length: Math.round(seconds * SAMPLE_RATE) },
		(_, index) => Math.sin((2 * Math.PI * 220 * index) / SAMPLE_RATE) * amplitude
	);
/**
 * Syllables: 0.25 s of sound, 0.15 s of near silence. A steady tone would not do: the VAD's noise floor follows a
 * sound that never pauses, as it does a fan, and after a few seconds takes it for silence.
 */
const speech = (seconds: number) =>
	Float32Array.from({ length: Math.round(seconds * SAMPLE_RATE) }, (_, index) =>
		index % (0.4 * SAMPLE_RATE) < 0.25 * SAMPLE_RATE
			? Math.sin((2 * Math.PI * 220 * index) / SAMPLE_RATE) * 0.3
			: Math.sin((2 * Math.PI * 220 * index) / SAMPLE_RATE) * 0.0005
	);
const silence = (seconds: number) => tone(seconds, 0.0005);

const join = (...parts: Float32Array[]) => {
	const out = new Float32Array(parts.reduce((total, part) => total + part.length, 0));
	parts.reduce((offset, part) => (out.set(part, offset), offset + part.length), 0);
	return out;
};

const rms = (samples: Float32Array) =>
	Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
const tick = () => new Promise((resolve) => setTimeout(resolve));

describe('UtteranceSegmenter', () => {
	let texts: SegmentText[];
	let transcribed: Float32Array[];
	let segmenter: UtteranceSegmenter;
	let heard: (audio: Float32Array) => string;
	/** When the audio fed so far ends: it is fed as if recorded from this moment on, without delay. */
	const STARTED_AT = 1_000_000;
	let fedSamples: number;

	/** The model's stand-in: answers with the length of the audio it was given, in samples. */
	const createSegmenter = (profile: SegmenterProfile) => {
		texts = [];
		transcribed = [];
		fedSamples = 0;
		heard = (audio) => String(audio.length);
		segmenter = new UtteranceSegmenter(
			async (audio) => {
				transcribed.push(audio);
				return heard(audio);
			},
			profile,
			(text) => texts.push(text),
			(error) => fail(error)
		);
	};

	/** Feeds audio in real-time-sized chunks, letting the transcriptions in between finish. */
	const feed = async (audio: Float32Array) => {
		for (let offset = 0; offset < audio.length; offset += CHUNK) {
			const chunk = audio.slice(offset, offset + CHUNK);
			fedSamples += chunk.length;
			segmenter.ingest(chunk, STARTED_AT + (fedSamples * 1000) / SAMPLE_RATE);
			await tick();
		}
	};

	const finals = () => texts.filter((text) => text.isFinal);
	const interims = () => texts.filter((text) => !text.isFinal);

	it('shows an utterance while it is spoken and commits it after a second of silence', async () => {
		createSegmenter(GPU_PROFILE);

		await feed(join(silence(1), speech(1.5)));
		expect(finals()).toEqual([]);
		expect(interims().length).toBeGreaterThan(0);

		await feed(silence(1.2));

		expect(finals().length).toBe(1);
		expect(new Set(texts.map((text) => text.segmentId))).toEqual(new Set([finals()[0].segmentId]));
	});

	it('keeps half a second from before the speech started, so the first syllable is not cut', async () => {
		createSegmenter(GPU_PROFILE);

		await feed(join(silence(1), speech(1), silence(1.2)));

		// 0.5 s before the speech, the speech, and the second of silence that ended it
		expect(Number(finals()[0].text) / SAMPLE_RATE).toBeCloseTo(0.5 + 1 + 1, 0);
	});

	it('ignores silence and sounds shorter than a quarter of a second', async () => {
		createSegmenter(GPU_PROFILE);

		await feed(join(silence(2), speech(0.1), silence(1.5)));

		expect(transcribed).toEqual([]);
	});

	it('splits an utterance that runs past the limit of its profile at its quietest moment', async () => {
		createSegmenter(CPU_PROFILE);

		await feed(join(silence(1), speech(11)));

		expect(finals().length).toBe(1);
		const committed = transcribed.find((audio) => String(audio.length) === finals()[0].text)!;
		expect(committed.length / SAMPLE_RATE).toBeLessThan(CPU_PROFILE.maxUtteranceSeconds);
		expect(rms(committed.subarray(committed.length - 320))).toBeLessThan(0.01);
	});

	it('updates unfinished text less often on the processor than on the GPU', async () => {
		const audio = join(silence(1), speech(6));
		createSegmenter(GPU_PROFILE);
		await feed(audio);
		const onGpu = interims().length;

		createSegmenter(CPU_PROFILE);
		await feed(audio);
		const onCpu = interims().length;

		expect(onCpu).toBeGreaterThan(0);
		expect(onCpu).toBeLessThan(onGpu / 2);
	});

	it('says when a committed utterance was spoken: from half a second before its speech to the end of its speech', async () => {
		createSegmenter(GPU_PROFILE);

		await feed(join(silence(2), speech(1.5), silence(1.2)));

		const [{ startedAt, endedAt }] = finals();
		expect(startedAt! - STARTED_AT).toBeGreaterThan(1400);
		expect(startedAt! - STARTED_AT).toBeLessThan(1600);
		// The last syllable ends 0.05 s before the 1.5 s are over.
		expect(endedAt! - STARTED_AT).toBeGreaterThan(3380);
		expect(endedAt! - STARTED_AT).toBeLessThan(3520);
		expect(interims().every((text) => text.startedAt === undefined)).toBeTrue();
	});

	it('times the two parts of a split utterance back to back', async () => {
		createSegmenter(CPU_PROFILE);

		await feed(join(silence(1), speech(11), silence(1.2)));

		const [first, second] = finals();
		expect(second.startedAt).toBe(first.endedAt);
		expect((first.endedAt! - first.startedAt!) / 1000).toBeCloseTo(Number(first.text) / SAMPLE_RATE, 1);
	});

	it('reports an utterance the model heard no words in, with an empty text', async () => {
		createSegmenter(GPU_PROFILE);
		heard = () => '';

		await feed(join(silence(1), speech(1), silence(1.2)));

		expect(texts).toEqual([
			{
				segmentId: jasmine.any(String),
				text: '',
				isFinal: true,
				startedAt: jasmine.any(Number),
				endedAt: jasmine.any(Number)
			}
		]);
	});

	it('commits the utterance being spoken when the microphone goes away', async () => {
		createSegmenter(GPU_PROFILE);
		await feed(join(silence(1), speech(1)));

		segmenter.flush();
		await tick();

		expect(finals().length).toBe(1);
	});
});
