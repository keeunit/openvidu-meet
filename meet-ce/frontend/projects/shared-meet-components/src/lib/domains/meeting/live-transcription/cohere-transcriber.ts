// comeet: adapted from rjwittams/earshot (Apache-2.0), src/asr.ts: Cohere Transcribe 2 Nano with onnxruntime-web,
// without word timestamps (captions don't need them) and with a WebAssembly fallback when WebGPU fails to start.
import * as ort from 'onnxruntime-web/webgpu';
import { GpuDecoder, type DecoderMeta } from './gpu-decoder';
import { LogMelExtractor, N_MELS } from './log-mel';
import {
	fetchModelFile,
	pickModelFiles,
	pruneModelCache,
	withExternalData,
	type ModelManifest,
	type TranscriptionDevice
} from './model-store';
import { Tokenizer, type TokenizerJson } from './tokenizer';

/** "▁", the decoder's start token. */
const DECODER_START = 13764;
const END_OF_TEXT = 3;
const MAX_TOKENS = 512;
/** A longer context than this is left out: the GPU decoder's prompt holds 256 tokens. */
const MAX_CONTEXT_TOKENS = 200;
/** Only for naming the cache outputs to keep on the GPU; the real layer count comes from cross_k. */
const MAX_LAYERS = 32;
const ORT_RUNTIME = 'ort-wasm-simd-threaded.asyncify';

/** Where the transcriber's files are served (all absolute URLs ending in "/"). */
export interface TranscriberSources {
	/** The model directory with manifest.json and the weights (self-hosted, see comeet's deploy/sync-asr-model.sh). */
	modelUrl: string;
	/** tokenizer.json and mel_filters.bin. */
	assetsUrl: string;
	/** onnxruntime-web's WebAssembly runtime. */
	runtimeUrl: string;
	/** Request headers for manifest.json and the weights (comeet serves the model only to signed-in users). */
	modelHeaders: Record<string, string>;
}

/** How the model was started on this device (comeet reports it with the caption performance). */
export interface TranscriberSetup {
	device: TranscriptionDevice;
	/** The encoder that runs: encoder-fp16.onnx or encoder.onnx. */
	encoder: string;
	/** The hand-written WebGPU decoder, or ONNX Runtime's on WebGPU or WebAssembly. */
	decoder: 'webgpu' | 'onnx-webgpu' | 'onnx-wasm';
	/** The GPU as the browser names it, empty without WebGPU. */
	gpu: string;
	/** WebAssembly threads. */
	threads: number;
	/** From the start of loading (download included) until the model was ready, in ms. */
	loadMs: number;
}

/** The text of one stretch of audio and what it cost. */
export interface Transcription {
	text: string;
	encoderMs: number;
	decoderMs: number;
	tokens: number;
}

/** Model bytes downloaded so far, and in all. */
export type LoadProgress = (loadedBytes: number, totalBytes: number) => void;

type ModelBytes = Record<string, Uint8Array<ArrayBuffer>>;
type Decoder = GpuDecoder | ort.InferenceSession;

export class CohereTranscriber {
	private constructor(
		readonly setup: TranscriberSetup,
		private readonly melExtractor: LogMelExtractor,
		private readonly tokenizer: Tokenizer,
		private readonly encoder: ort.InferenceSession,
		private readonly decoder: Decoder,
		private readonly language: string,
		private readonly readsContext: boolean
	) {}

	private encodedContext: { text: string; tokens: number[] } = { text: '', tokens: [] };

	/** Where the model runs. */
	get device(): TranscriptionDevice {
		return this.setup.device;
	}

	/**
	 * Downloads (or reads from Cache Storage) and starts the model: on WebGPU if it works here, else on WebAssembly.
	 * It transcribes `language` (a code such as "en") instead of detecting the language of every utterance.
	 */
	static async load(
		sources: TranscriberSources,
		language: string,
		onProgress: LoadProgress
	): Promise<CohereTranscriber> {
		const started = performance.now();
		ort.env.logLevel = 'error'; // the graphs carry harmless unused-initializer warnings
		ort.env.wasm.wasmPaths = {
			mjs: `${sources.runtimeUrl}${ORT_RUNTIME}.mjs`,
			wasm: `${sources.runtimeUrl}${ORT_RUNTIME}.wasm`
		};
		// Threads need cross-origin isolation (comeet's Caddyfile sends COOP/COEP on /meet). Half the cores at most,
		// so the call itself (WebRTC, video decoding) keeps the rest.
		ort.env.wasm.numThreads = self.crossOriginIsolated
			? Math.max(1, Math.min(4, Math.floor(navigator.hardwareConcurrency / 2)))
			: 1;

		const [manifest, melFilters, tokenizerJson] = await Promise.all([
			fetchJson<ModelManifest>(`${sources.modelUrl}manifest.json`, sources.modelHeaders),
			fetch(`${sources.assetsUrl}mel_filters.bin`).then((response) => response.arrayBuffer()),
			fetchJson<TokenizerJson>(`${sources.assetsUrl}tokenizer.json`)
		]);
		await pruneModelCache(sources.modelUrl, manifest);
		const download = createDownloader(sources, manifest, onProgress);
		const melExtractor = new LogMelExtractor(new Float32Array(melFilters));
		const tokenizer = new Tokenizer(tokenizerJson);
		const readsContext = manifest.context === true;
		const gpu = 'gpu' in navigator ? await navigator.gpu.requestAdapter().catch(() => null) : null;
		const setup = (device: TranscriptionDevice, encoder: string, decoder: Decoder): TranscriberSetup => ({
			device,
			encoder,
			decoder: decoder instanceof GpuDecoder ? 'webgpu' : device === 'webgpu' ? 'onnx-webgpu' : 'onnx-wasm',
			gpu: gpu ? [gpu.info.vendor, gpu.info.architecture, gpu.info.description].filter(Boolean).join(' ') : '',
			threads: ort.env.wasm.numThreads ?? 1,
			loadMs: Math.round(performance.now() - started)
		});

		if (gpu) {
			try {
				const { encoder, encoderFile, decoder } = await loadOnGpu(manifest, gpu, download);
				const ready = setup('webgpu', encoderFile, decoder);
				return new CohereTranscriber(ready, melExtractor, tokenizer, encoder, decoder, language, readsContext);
			} catch (error) {
				console.warn('Speech recognition could not start on WebGPU, using WebAssembly', error);
			}
		}

		const bytes = await download(pickModelFiles(manifest, null).files);
		const encoder = await createSession('encoder.onnx', bytes, sessionOptions('wasm', []));
		const decoder = await createSession('decoder.onnx', bytes, sessionOptions('wasm', []));
		const ready = setup('wasm', 'encoder.onnx', decoder);
		return new CohereTranscriber(ready, melExtractor, tokenizer, encoder, decoder, language, readsContext);
	}

	/**
	 * The text spoken in a stretch of 16 kHz mono audio (at most ~35 s). `context` is the conversation before it
	 * (see CaptionContext), which only a model tuned for it is given.
	 */
	async transcribe(audio: Float32Array, context = ''): Promise<Transcription> {
		const started = performance.now();
		const { features, frames } = this.melExtractor.extract(audio);
		const input = new ort.Tensor('float32', features, [1, frames, N_MELS]);
		const encoded = await this.encoder.run({ features: input }, ['cross_k', 'cross_v']);
		const encodedAt = performance.now();
		const crossK = encoded['cross_k'];
		const crossV = encoded['cross_v'];
		const prompt = this.prompt(context);
		let tokens: number[];

		try {
			tokens =
				this.decoder instanceof GpuDecoder
					? await this.decodeOnGpu(this.decoder, prompt, crossK, crossV)
					: await this.decodeWithOrt(this.decoder, prompt, crossK, crossV);
		} finally {
			crossK.dispose();
			crossV.dispose();
		}

		return {
			text: this.tokenizer.decode(tokens).trim(),
			encoderMs: encodedAt - started,
			decoderMs: performance.now() - encodedAt,
			tokens: tokens.length
		};
	}

	private prompt(context: string): number[] {
		return [
			DECODER_START,
			this.tokenizer.id('<|startofcontext|>'),
			...this.contextTokens(context),
			this.tokenizer.id('<|startoftranscript|>'),
			this.tokenizer.id('<|pnc|>'),
			this.tokenizer.id('<|clean|>'),
			// The slot where the model would otherwise name the language it hears (as earshot does).
			this.tokenizer.id(`<|${this.language}|>`)
		];
	}

	/** An utterance is transcribed many times as it grows, with the same context: it is encoded once. */
	private contextTokens(context: string): number[] {
		if (!this.readsContext) return [];

		if (context !== this.encodedContext.text) {
			const tokens = this.tokenizer.encode(context);
			this.encodedContext = { text: context, tokens: tokens.length > MAX_CONTEXT_TOKENS ? [] : tokens };
		}

		return this.encodedContext.tokens;
	}

	private decodeOnGpu(
		decoder: GpuDecoder,
		prompt: number[],
		crossK: ort.Tensor,
		crossV: ort.Tensor
	): Promise<number[]> {
		decoder.setCross(crossK.gpuBuffer as GPUBuffer, crossV.gpuBuffer as GPUBuffer, crossK.dims[2]);
		return decoder.decode(prompt, { eos: END_OF_TEXT, maxLength: MAX_TOKENS });
	}

	/** Greedy decoding with the fused decoder.onnx: one run per token, per-layer KV caches fed back. */
	private async decodeWithOrt(
		decoder: ort.InferenceSession,
		prompt: number[],
		crossK: ort.Tensor,
		crossV: ort.Tensor
	): Promise<number[]> {
		const layers = crossK.dims[0];
		const pastShape = (decoder.inputMetadata.find((input) => input.name === 'past_k_0') as { shape?: number[] })
			?.shape;
		const [, kvHeads = 4, , headDim = 128] = pastShape ?? [];
		const empty = () => new ort.Tensor('float32', new Float32Array(0), [1, kvHeads, 0, headDim]);
		let cache: Record<string, ort.Tensor> = {};

		for (let layer = 0; layer < layers; layer++) {
			cache[`past_k_${layer}`] = empty();
			cache[`past_v_${layer}`] = empty();
		}

		let inputIds = prompt;
		let pastLength = 0;
		const tokens: number[] = [];

		try {
			while (prompt.length + tokens.length < MAX_TOKENS) {
				const result = await decoder.run({
					input_ids: new ort.Tensor('int64', BigInt64Array.from(inputIds, BigInt), [1, inputIds.length]),
					cross_k: crossK,
					cross_v: crossV,
					seqlens_k: new ort.Tensor('int32', Int32Array.of(pastLength + inputIds.length - 1), [1]),
					total_seq_len: new ort.Tensor('int32', Int32Array.of(pastLength + inputIds.length), []),
					...cache
				});
				pastLength += inputIds.length;
				Object.values(cache).forEach((tensor) => tensor.dispose());
				cache = Object.fromEntries(
					Object.keys(cache).map((name) => [name, result[name.replace('past', 'present')]])
				);
				const logits = result['logits'].data as Float32Array;
				let best = 0;

				for (let index = 1; index < logits.length; index++) {
					if (logits[index] > logits[best]) best = index;
				}

				result['logits'].dispose();

				if (best === END_OF_TEXT) break;

				tokens.push(best);
				inputIds = [best];
			}
		} finally {
			Object.values(cache).forEach((tensor) => tensor.dispose());
		}

		return tokens;
	}
}

/**
 * The WebGPU encoder (fp16 where the GPU has shader-f16, else fp32) and the hand-written WebGPU decoder, each falling
 * back to the next best on this GPU when it fails to start.
 */
async function loadOnGpu(
	manifest: ModelManifest,
	gpu: GPUAdapter,
	download: (files: string[]) => Promise<ModelBytes>
): Promise<{ encoder: ort.InferenceSession; encoderFile: string; decoder: Decoder }> {
	const { encoderFile, customDecoder, files } = pickModelFiles(manifest, gpu);
	const bytes = await download(files);
	// Cross-attention K/V stay on the GPU for the decoder.
	const encoderOptions = sessionOptions('webgpu', ['cross_k', 'cross_v']);
	let encoder: ort.InferenceSession;
	let usedEncoder = encoderFile;

	try {
		encoder = await createSession(encoderFile, bytes, encoderOptions);
	} catch (error) {
		if (encoderFile === 'encoder.onnx') throw error;

		console.warn('The fp16 speech encoder failed on this GPU, using the fp32 one', error);
		const fp32Bytes = await download(withExternalData(manifest, 'encoder.onnx'));
		encoder = await createSession('encoder.onnx', fp32Bytes, encoderOptions);
		usedEncoder = 'encoder.onnx';
	}

	const cacheOutputs = [...Array(MAX_LAYERS).keys()].flatMap((layer) => [`present_k_${layer}`, `present_v_${layer}`]);
	const loadOrtDecoder = async () =>
		createSession(
			'decoder.onnx',
			await download(withExternalData(manifest, 'decoder.onnx')),
			sessionOptions('webgpu', cacheOutputs)
		);

	if (!customDecoder) return { encoder, encoderFile: usedEncoder, decoder: await loadOrtDecoder() };

	try {
		const meta = JSON.parse(new TextDecoder().decode(bytes['decoder.json'])) as DecoderMeta;
		const device = (await ort.env.webgpu.device) as GPUDevice;
		const decoder = await GpuDecoder.create(device, meta, bytes['decoder.bin'].buffer, MAX_TOKENS);
		return { encoder, encoderFile: usedEncoder, decoder };
	} catch (error) {
		console.warn("The WebGPU speech decoder failed on this GPU, using ONNX Runtime's", error);
		return { encoder, encoderFile: usedEncoder, decoder: await loadOrtDecoder() };
	}
}

function sessionOptions(device: TranscriptionDevice, gpuOutputs: string[]): ort.InferenceSession.SessionOptions {
	return {
		executionProviders: [device],
		graphOptimizationLevel: 'all',
		...(device === 'webgpu' && gpuOutputs.length
			? {
					preferredOutputLocation: Object.fromEntries(
						gpuOutputs.map((output) => [output, 'gpu-buffer' as const])
					)
				}
			: {})
	};
}

/** A session from a model file whose weights may be in "<file>.data" (uploaded straight to the GPU then). */
function createSession(
	file: string,
	bytes: ModelBytes,
	options: ort.InferenceSession.SessionOptions
): Promise<ort.InferenceSession> {
	const externalData = bytes[`${file}.data`];
	return ort.InferenceSession.create(
		bytes[file],
		externalData ? { ...options, externalData: [{ path: `${file}.data`, data: externalData }] } : options
	);
}

/** Downloads model files, reporting the bytes of every file asked for so far as one progress. */
function createDownloader(
	{ modelUrl, modelHeaders }: TranscriberSources,
	manifest: ModelManifest,
	onProgress: LoadProgress
): (files: string[]) => Promise<ModelBytes> {
	const loaded = new Map<string, number>();

	const report = () => {
		let loadedBytes = 0;
		let totalBytes = 0;

		for (const [file, bytes] of loaded) {
			loadedBytes += bytes;
			totalBytes += manifest.files[file].size;
		}

		onProgress(loadedBytes, totalBytes);
	};

	return async (files) => {
		files.forEach((file) => loaded.set(file, loaded.get(file) ?? 0));
		report();
		const contents = await Promise.all(
			files.map((file) =>
				fetchModelFile(modelUrl, modelHeaders, file, manifest, (bytes) => {
					loaded.set(file, bytes);
					report();
				})
			)
		);
		return Object.fromEntries(files.map((file, index) => [file, contents[index]]));
	};
}

async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
	// The manifest is revalidated every time, so a republished model is picked up on the next start.
	const response = await fetch(url, { cache: 'no-cache', headers });

	if (!response.ok) throw new Error(`${url}: the server answered ${response.status}`);

	return (await response.json()) as T;
}
