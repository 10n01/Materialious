import type { TranscriptSentence } from '#lib/player/transcript';

// Machine translation of a transcript through Google Translate's keyless web endpoint
// (client=gtx, the one browser extensions use). It is unofficial: it may be rate limited
// or stop working, so callers must handle failures.
const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
// Characters per request; sentences are sent one per line so each keeps its timing.
const CHUNK_CHARS = 3500;
const CONCURRENCY = 3;
// Translations kept on the device, most recent first.
const STORAGE_KEY = 'tvTranscriptTranslations';
const STORAGE_ENTRIES = 15;

const memoryCache = new Map<string, string[]>();

function readStored(): { key: string; lines: string[] }[] {
	try {
		const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

function loadCached(key: string): string[] | undefined {
	const cached = memoryCache.get(key);
	if (cached) return cached;
	const stored = readStored().find((entry) => entry.key === key)?.lines;
	if (stored) memoryCache.set(key, stored);
	return stored;
}

function storeCached(key: string, lines: string[]) {
	memoryCache.set(key, lines);
	const entries = [{ key, lines }, ...readStored().filter((entry) => entry.key !== key)];
	// Drop the oldest entries until it fits (localStorage is a few MB).
	for (let count = Math.min(entries.length, STORAGE_ENTRIES); count > 0; count--) {
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, count)));
			return;
		} catch {
			// Quota exceeded: try with fewer entries.
		}
	}
}

async function requestTranslation(lines: string[], from: string, to: string): Promise<string[]> {
	const params = new URLSearchParams({ client: 'gtx', sl: from, tl: to, dt: 't' });
	const resp = await fetch(`${ENDPOINT}?${params}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
		body: new URLSearchParams({ q: lines.join('\n') })
	});
	if (!resp.ok) throw new Error(`Translate request failed: ${resp.status}`);
	const data = await resp.json();
	// data[0] holds [translated, original, ...] segments; joined they keep the line breaks.
	const text = (data?.[0] ?? []).map((segment: unknown[]) => segment?.[0] ?? '').join('');
	return text.split('\n').map((line: string) => line.trim());
}

/** Translate lines, keeping one output line per input line. */
async function translateLines(lines: string[], from: string, to: string): Promise<string[]> {
	const translated = await requestTranslation(lines, from, to);
	if (translated.length === lines.length) return translated;
	// The line breaks were not kept: split the chunk until they are.
	if (lines.length === 1) return [translated.join(' ')];
	const half = Math.ceil(lines.length / 2);
	return [
		...(await translateLines(lines.slice(0, half), from, to)),
		...(await translateLines(lines.slice(half), from, to))
	];
}

function makeChunks(sentences: TranscriptSentence[]): { start: number; end: number }[] {
	const chunks: { start: number; end: number }[] = [];
	let start = 0;
	let size = 0;
	sentences.forEach((sentence, index) => {
		if (index > start && size + sentence.text.length + 1 > CHUNK_CHARS) {
			chunks.push({ start, end: index });
			start = index;
			size = 0;
		}
		size += sentence.text.length + 1;
	});
	if (start < sentences.length) chunks.push({ start, end: sentences.length });
	return chunks;
}

/**
 * Translate a transcript sentence by sentence, keeping timings and paragraphs. The chunk
 * around `firstIndex` (where the video is) is translated first; `onProgress` receives the
 * transcript after each chunk, with the sentences not translated yet still in the source
 * language. Resolves with the full translation, or rejects if a chunk fails.
 */
export async function translateTranscript(
	key: string,
	sentences: TranscriptSentence[],
	from: string,
	to: string,
	firstIndex: number,
	onProgress: (sentences: TranscriptSentence[]) => void
): Promise<TranscriptSentence[]> {
	const cacheKey = `${key}:${from}>${to}`;
	const cached = loadCached(cacheKey);
	if (cached && cached.length === sentences.length) {
		return sentences.map((sentence, index) => ({ ...sentence, text: cached[index] }));
	}

	const lines = sentences.map((sentence) => sentence.text.replace(/\s+/g, ' ').trim());
	const result = [...lines];
	const chunks = makeChunks(sentences);
	const first = Math.max(
		0,
		chunks.findIndex((chunk) => firstIndex >= chunk.start && firstIndex < chunk.end)
	);
	// Nearest chunks to the current position first.
	const queue = chunks
		.map((chunk, index) => ({ chunk, distance: Math.abs(index - first) }))
		.sort((a, b) => a.distance - b.distance)
		.map((item) => item.chunk);

	const build = () => sentences.map((sentence, index) => ({ ...sentence, text: result[index] }));

	const translateChunk = async (chunk: { start: number; end: number }) => {
		const translated = await translateLines(lines.slice(chunk.start, chunk.end), from, to);
		translated.forEach((text, offset) => {
			if (text) result[chunk.start + offset] = text;
		});
		onProgress(build());
	};
	const worker = async () => {
		for (let chunk = queue.shift(); chunk; chunk = queue.shift()) await translateChunk(chunk);
	};

	// The chunk being watched alone first, so it shows up as soon as possible.
	const firstChunk = queue.shift();
	if (firstChunk) await translateChunk(firstChunk);
	await Promise.all(Array.from({ length: CONCURRENCY }, worker));

	storeCached(cacheKey, result);
	return build();
}
