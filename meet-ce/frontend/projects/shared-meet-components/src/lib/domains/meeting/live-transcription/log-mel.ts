// comeet: adapted from rjwittams/earshot (Apache-2.0), src/features.ts.
//
// Log-mel features matching transformers' CohereAsrFeatureExtractor (without dither).
// Input: 16 kHz mono audio. Output: frames x 128 normalised log-mel values, row-major.

export const SAMPLE_RATE = 16000;
const N_FFT = 512;
const WINDOW_LENGTH = 400;
const HOP_LENGTH = 160;
export const N_MELS = 128;
const N_BINS = N_FFT / 2 + 1;
const PREEMPHASIS = 0.97;
const LOG_GUARD = 2 ** -24;
const NORMALISATION_EPSILON = 1e-5;

// Symmetric Hann window (torch periodic=False), centred inside the n_fft frame.
const WINDOW_OFFSET = (N_FFT - WINDOW_LENGTH) / 2;
const hannWindow = new Float32Array(N_FFT);

for (let index = 0; index < WINDOW_LENGTH; index++) {
	hannWindow[WINDOW_OFFSET + index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (WINDOW_LENGTH - 1));
}

// A 512-point real FFT done as a 256-point complex FFT of the even/odd samples plus one untangling pass.
const HALF_FFT = N_FFT / 2;
const HALF_FFT_BITS = Math.log2(HALF_FFT);
const bitReversed = new Uint16Array(HALF_FFT);

for (let index = 0; index < HALF_FFT; index++) {
	let reversed = 0;

	for (let bit = 0; bit < HALF_FFT_BITS; bit++) reversed |= ((index >> bit) & 1) << (HALF_FFT_BITS - 1 - bit);

	bitReversed[index] = reversed;
}

// Twiddles of the 256-point FFT, then e^{-2πik/512} for the untangling.
const halfCos = new Float64Array(HALF_FFT / 2);
const halfSin = new Float64Array(HALF_FFT / 2);

for (let index = 0; index < HALF_FFT / 2; index++) {
	halfCos[index] = Math.cos((2 * Math.PI * index) / HALF_FFT);
	halfSin[index] = -Math.sin((2 * Math.PI * index) / HALF_FFT);
}

const fullCos = new Float64Array(HALF_FFT + 1);
const fullSin = new Float64Array(HALF_FFT + 1);

for (let bin = 0; bin <= HALF_FFT; bin++) {
	fullCos[bin] = Math.cos((2 * Math.PI * bin) / N_FFT);
	fullSin[bin] = -Math.sin((2 * Math.PI * bin) / N_FFT);
}

function halfFft(real: Float64Array, imaginary: Float64Array): void {
	for (let index = 0; index < HALF_FFT; index++) {
		const swapWith = bitReversed[index];

		if (swapWith > index) {
			[real[index], real[swapWith]] = [real[swapWith], real[index]];
			[imaginary[index], imaginary[swapWith]] = [imaginary[swapWith], imaginary[index]];
		}
	}

	for (let size = 2; size <= HALF_FFT; size <<= 1) {
		const half = size >> 1;
		const step = HALF_FFT / size;

		for (let start = 0; start < HALF_FFT; start += size) {
			for (let offset = 0, twiddle = 0; offset < half; offset++, twiddle += step) {
				const cos = halfCos[twiddle];
				const sin = halfSin[twiddle];
				const top = start + offset;
				const bottom = top + half;
				const productReal = real[bottom] * cos - imaginary[bottom] * sin;
				const productImaginary = real[bottom] * sin + imaginary[bottom] * cos;
				real[bottom] = real[top] - productReal;
				imaginary[bottom] = imaginary[top] - productImaginary;
				real[top] += productReal;
				imaginary[top] += productImaginary;
			}
		}
	}
}

/** |X[k]|^2 for k = 0..256 of the 512-point real signal `frame`. */
function powerSpectrum(frame: Float64Array, real: Float64Array, imaginary: Float64Array, power: Float64Array): void {
	for (let index = 0; index < HALF_FFT; index++) {
		real[index] = frame[2 * index];
		imaginary[index] = frame[2 * index + 1];
	}

	halfFft(real, imaginary);

	for (let bin = 0; bin <= HALF_FFT; bin++) {
		const first = bin % HALF_FFT;
		const mirrored = (HALF_FFT - bin) % HALF_FFT;
		const evenReal = (real[first] + real[mirrored]) / 2;
		const evenImaginary = (imaginary[first] - imaginary[mirrored]) / 2;
		const oddReal = (imaginary[first] + imaginary[mirrored]) / 2;
		const oddImaginary = (real[mirrored] - real[first]) / 2;
		const spectrumReal = evenReal + fullCos[bin] * oddReal - fullSin[bin] * oddImaginary;
		const spectrumImaginary = evenImaginary + fullCos[bin] * oddImaginary + fullSin[bin] * oddReal;
		power[bin] = spectrumReal * spectrumReal + spectrumImaginary * spectrumImaginary;
	}
}

// Slaney mel filters are narrow triangles (~500 of 33k weights are nonzero): keep each row's nonzero span.
interface SparseMelRow {
	firstBin: number;
	weights: Float64Array;
}

function sparseMelRows(melFilters: Float32Array): SparseMelRow[] {
	const rows: SparseMelRow[] = [];

	for (let mel = 0; mel < N_MELS; mel++) {
		const row = melFilters.subarray(mel * N_BINS, (mel + 1) * N_BINS);
		let firstBin = 0;
		let endBin = N_BINS;

		while (firstBin < N_BINS && row[firstBin] === 0) firstBin++;

		while (endBin > firstBin && row[endBin - 1] === 0) endBin--;

		rows.push({ firstBin, weights: Float64Array.from(row.subarray(firstBin, endBin)) });
	}

	return rows;
}

/** Computes the model's input features. `melFilters` is the [128 x 257] filter bank, row-major. */
export class LogMelExtractor {
	private readonly melRows: SparseMelRow[];

	constructor(melFilters: Float32Array) {
		this.melRows = sparseMelRows(melFilters);
	}

	extract(audio: Float32Array): { features: Float32Array; frames: number } {
		const length = audio.length;
		// Valid frames only: the last STFT frame is masked out upstream.
		const frames = Math.floor(length / HOP_LENGTH);

		if (frames < 2) throw new Error('audio too short');

		const emphasised = new Float32Array(length);
		emphasised[0] = audio[0];

		for (let index = 1; index < length; index++) emphasised[index] = audio[index] - PREEMPHASIS * audio[index - 1];

		const features = new Float32Array(frames * N_MELS);
		// Zeros outside the 400-sample window stay zero.
		const frame = new Float64Array(N_FFT);
		const real = new Float64Array(HALF_FFT);
		const imaginary = new Float64Array(HALF_FFT);
		const power = new Float64Array(N_BINS);

		for (let frameIndex = 0; frameIndex < frames; frameIndex++) {
			// centre=True with zero padding
			const start = frameIndex * HOP_LENGTH - N_FFT / 2 + WINDOW_OFFSET;

			for (let offset = 0; offset < WINDOW_LENGTH; offset++) {
				const sampleIndex = start + offset;
				const sample = sampleIndex >= 0 && sampleIndex < length ? emphasised[sampleIndex] : 0;
				frame[WINDOW_OFFSET + offset] = sample * hannWindow[WINDOW_OFFSET + offset];
			}

			powerSpectrum(frame, real, imaginary, power);
			const rowStart = frameIndex * N_MELS;

			for (let mel = 0; mel < N_MELS; mel++) {
				const { firstBin, weights } = this.melRows[mel];
				let energy = 0;

				for (let weight = 0; weight < weights.length; weight++)
					energy += weights[weight] * power[firstBin + weight];

				features[rowStart + mel] = Math.log(energy + LOG_GUARD);
			}
		}

		normalisePerMelBin(features, frames);
		return { features, frames };
	}
}

/** Per-mel-bin normalisation over time (unbiased standard deviation). */
function normalisePerMelBin(features: Float32Array, frames: number): void {
	const mean = new Float64Array(N_MELS);
	const squares = new Float64Array(N_MELS);

	for (let frame = 0; frame < frames; frame++) {
		for (let mel = 0; mel < N_MELS; mel++) mean[mel] += features[frame * N_MELS + mel];
	}

	for (let mel = 0; mel < N_MELS; mel++) mean[mel] /= frames;

	for (let frame = 0; frame < frames; frame++) {
		for (let mel = 0; mel < N_MELS; mel++) {
			const deviation = features[frame * N_MELS + mel] - mean[mel];
			squares[mel] += deviation * deviation;
		}
	}

	const inverseDeviation = new Float64Array(N_MELS);

	for (let mel = 0; mel < N_MELS; mel++) {
		inverseDeviation[mel] = 1 / (Math.sqrt(squares[mel] / (frames - 1)) + NORMALISATION_EPSILON);
	}

	for (let frame = 0; frame < frames; frame++) {
		for (let mel = 0; mel < N_MELS; mel++) {
			const index = frame * N_MELS + mel;
			features[index] = (features[index] - mean[mel]) * inverseDeviation[mel];
		}
	}
}
