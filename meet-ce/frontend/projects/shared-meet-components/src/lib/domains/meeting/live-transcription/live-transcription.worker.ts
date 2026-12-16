// comeet: the live captions worker. It runs Cohere Transcribe 2 Nano on the local microphone, off the page's thread:
// the capture worklet posts the microphone's audio straight here, and only caption text goes back to the page.
import { CaptionContext, speakerName } from './caption-context';
import { CaptionStats } from './caption-stats';
import { CohereTranscriber } from './cohere-transcriber';
import type { FromTranscriptionWorker, ToTranscriptionWorker } from './live-transcription.model';
import { SAMPLE_RATE } from './log-mel';
import { SampleClock } from './sample-clock';
import { CPU_PROFILE, GPU_PROFILE, UtteranceSegmenter } from './utterance-segmenter';

/** How often what transcribing cost is reported to the page (for comeet's caption performance page). */
const STATS_EVERY_MS = 60_000;

let segmenter: UtteranceSegmenter | undefined;
const conversation = new CaptionContext();
const clock = new SampleClock();

const post = (message: FromTranscriptionWorker) => postMessage(message);

addEventListener('message', ({ data }: MessageEvent<ToTranscriptionWorker>) => {
	if (data.type === 'flush') {
		segmenter?.flush();
		clock.reset();
		return;
	}

	if (data.type === 'heard') {
		conversation.add(speakerName(data.speaker), data.text);
		return;
	}

	void start(data);
});

async function start({
	sources,
	language,
	speaker,
	audio,
	sampleRate
}: Extract<ToTranscriptionWorker, { type: 'start' }>): Promise<void> {
	const me = speakerName(speaker);

	try {
		const transcriber = await CohereTranscriber.load(sources, language, (loadedBytes, totalBytes) =>
			post({ type: 'progress', loadedBytes, totalBytes })
		);
		const stats = new CaptionStats();
		segmenter = new UtteranceSegmenter(
			async (pcm) => {
				const started = performance.now();
				const transcription = await transcriber.transcribe(pcm, conversation.before(me));
				stats.add(pcm.length / SAMPLE_RATE, transcription, performance.now() - started);
				return transcription.text;
			},
			transcriber.device === 'webgpu' ? GPU_PROFILE : CPU_PROFILE,
			(segment) => {
				if (segment.isFinal) conversation.add(me, segment.text);

				post({ type: 'text', segment });
			},
			(error) => post({ type: 'error', message: errorMessage(error) })
		);
		post({ type: 'ready', device: transcriber.device, setup: transcriber.setup });
		setInterval(() => {
			const taken = stats.take();

			if (taken) post({ type: 'stats', window: taken });
		}, STATS_EVERY_MS);
		// Audio that arrived while the model was loading is dropped: nobody waits for captions of it.
		const resample = createResampler(sampleRate);

		audio.onmessage = ({ data }: MessageEvent<Float32Array>) => {
			const pcm = resample(data);
			segmenter!.ingest(pcm, clock.advance(pcm.length));
		};
	} catch (error) {
		console.error('Live captions could not start', error);
		post({ type: 'error', message: errorMessage(error) });
	}
}

/** Stateful box-filter resampler from the microphone's rate to 16 kHz (from earshot's src/live.ts, Apache-2.0). */
function createResampler(fromRate: number): (input: Float32Array) => Float32Array {
	const ratio = fromRate / SAMPLE_RATE;
	let rest = new Float32Array(0);

	return (input) => {
		const samples = new Float32Array(rest.length + input.length);
		samples.set(rest);
		samples.set(input, rest.length);
		const outputLength = Math.floor(samples.length / ratio);
		const output = new Float32Array(outputLength);

		for (let index = 0; index < outputLength; index++) {
			const from = Math.floor(index * ratio);
			const to = Math.max(from + 1, Math.floor((index + 1) * ratio));
			let sum = 0;

			for (let sample = from; sample < to; sample++) sum += samples[sample];

			output[index] = sum / (to - from);
		}

		rest = samples.slice(Math.floor(outputLength * ratio));
		return output;
	};
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
