// comeet: adapted from rjwittams/earshot (Apache-2.0), src/modelstore.ts. Earshot keeps the model in the Origin
// Private File System; comeet keeps it in Cache Storage only, under the file's sha256 from the self-hosted
// manifest.json, so a republished model is downloaded again and the old copy is dropped.

export const MODEL_CACHE_NAME = 'comeet-transcription-models-v1';

/** A model's manifest.json (written by earshot's scripts/manifest.py): its files with their sizes and hashes. */
export interface ModelManifest {
	files: Record<string, { sha256: string; size: number }>;
	/**
	 * Whether the model was tuned to read the conversation before an utterance in its prompt (asr-tune's ctx.py).
	 * A model that was not answers nothing or repeats itself when given one.
	 */
	context?: boolean;
}

export type TranscriptionDevice = 'webgpu' | 'wasm';
export type EncoderFile = 'encoder-fp16.onnx' | 'encoder.onnx';
/** Bytes received so far of one file. */
export type FileProgress = (loadedBytes: number) => void;

/** The model files a device loads, see {@link pickModelFiles}. */
export interface ModelFiles {
	encoderFile: EncoderFile;
	/** Whether the hand-written WebGPU decoder (decoder.bin) is used instead of ONNX Runtime's decoder.onnx. */
	customDecoder: boolean;
	files: string[];
}

/** A model file with its weights in "<name>.data" next to it, as ONNX Runtime wants them. */
export const withExternalData = (manifest: ModelManifest, file: string): string[] =>
	manifest.files[`${file}.data`] ? [file, `${file}.data`] : [file];

/**
 * Which of the model's files a device loads. On WebGPU: the fp16 encoder where the GPU has shader-f16 (~1.7x faster,
 * same accuracy), and the hand-written decoder. On WebAssembly: the fp32 encoder and ONNX Runtime's decoder. The
 * alignment head (word timestamps) is never needed for captions.
 */
export function pickModelFiles(manifest: ModelManifest, gpu: GPUAdapter | null): ModelFiles {
	const customDecoder = !!gpu && !!manifest.files['decoder.bin'];
	const encoderFile: EncoderFile =
		gpu?.features.has('shader-f16') && manifest.files['encoder-fp16.onnx'] ? 'encoder-fp16.onnx' : 'encoder.onnx';
	const decoderFiles = customDecoder ? ['decoder.bin', 'decoder.json'] : withExternalData(manifest, 'decoder.onnx');
	return { encoderFile, customDecoder, files: [...withExternalData(manifest, encoderFile), ...decoderFiles] };
}

/**
 * Fetches one model file from Cache Storage, or from the server (then stores it). The cache key carries the hash,
 * so the immutable HTTP caching of the weights can never hand out an old version under a new manifest.
 */
export async function fetchModelFile(
	baseUrl: string,
	headers: Record<string, string>,
	file: string,
	manifest: ModelManifest,
	onProgress: FileProgress
): Promise<Uint8Array<ArrayBuffer>> {
	const { sha256, size } = manifest.files[file];
	const url = `${baseUrl}${file}?v=${sha256.slice(0, 16)}`;
	const cache = await openCache();
	const cached = await cache?.match(url);

	if (cached) {
		const bytes = new Uint8Array(await cached.arrayBuffer());

		if (bytes.length === size) {
			onProgress(size);
			return bytes;
		}

		await cache!.delete(url);
	}

	// no-store: Cache Storage keeps the file, the HTTP cache would only hold a second copy of ~300 MB.
	const response = await fetch(url, { cache: 'no-store', headers });

	if (!response.ok || !response.body) throw new Error(`${file}: the server answered ${response.status}`);

	const bytes = await readWithProgress(response.body, size, onProgress);

	if (bytes.length !== size) throw new Error(`${file}: received ${bytes.length} of ${size} bytes`);

	try {
		await cache?.put(url, new Response(bytes));
	} catch (error) {
		// Over the storage quota: it still runs, and downloads again next time.
		console.warn(`Could not keep ${file} on this device`, error);
	}

	return bytes;
}

/** Deletes the stored files of the model under `baseUrl` that its current manifest no longer lists. */
export async function pruneModelCache(baseUrl: string, manifest: ModelManifest): Promise<void> {
	const cache = await openCache();

	if (!cache) return;

	const current = new Set(
		Object.entries(manifest.files).map(([file, { sha256 }]) => `${baseUrl}${file}?v=${sha256.slice(0, 16)}`)
	);

	for (const request of await cache.keys()) {
		if (request.url.startsWith(baseUrl) && !current.has(request.url)) await cache.delete(request);
	}
}

async function openCache(): Promise<Cache | null> {
	try {
		return await caches.open(MODEL_CACHE_NAME);
	} catch {
		// No Cache Storage here (an insecure context, or storage blocked): download every time.
		return null;
	}
}

async function readWithProgress(
	body: ReadableStream<Uint8Array<ArrayBuffer>>,
	size: number,
	onProgress: FileProgress
): Promise<Uint8Array<ArrayBuffer>> {
	const bytes = new Uint8Array(size);
	const reader = body.getReader();
	let received = 0;

	for (;;) {
		const { done, value } = await reader.read();

		if (done) break;

		if (received + value.length > size) throw new Error(`received more than the ${size} bytes in the manifest`);

		bytes.set(value, received);
		received += value.length;
		onProgress(received);
	}

	return bytes.subarray(0, received);
}
