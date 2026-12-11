import type { Captions, FallbackPatches } from '#lib/api/model';
import { getCaptionUrl } from '#lib/player/captions';

export interface TranscriptLine {
	start: number;
	end: number;
	text: string;
}

// Cues this short only repeat the previous line in YouTube's "rolling" auto-generated captions.
const MIN_CUE_SECONDS = 0.05;

const cache = new Map<string, TranscriptLine[]>();

function parseTimestamp(value: string): number {
	const parts = value.trim().split(':');
	let seconds = 0;
	for (const part of parts) seconds = seconds * 60 + parseFloat(part);
	return seconds;
}

const entities: Record<string, string> = {
	'&amp;': '&',
	'&lt;': '<',
	'&gt;': '>',
	'&quot;': '"',
	'&#39;': "'",
	'&apos;': "'",
	'&nbsp;': ' '
};

function cleanText(line: string): string {
	return line
		.replace(/<[^>]*>/g, '')
		.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (match) => entities[match] ?? match)
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Parse WebVTT into transcript lines. Handles YouTube's rolling auto-generated captions,
 * where every cue repeats the previous line followed by the new one with per-word timing
 * tags: only rows not already emitted are kept, each cue starting a new line.
 */
export function parseTranscript(vtt: string): TranscriptLine[] {
	const lines: TranscriptLine[] = [];
	const blocks = vtt.replace(/\r/g, '').split(/\n{2,}/);
	let lastText = '';

	for (const block of blocks) {
		const rows = block.split('\n');
		const timingIndex = rows.findIndex((row) => row.includes('-->'));
		if (timingIndex === -1) continue;

		const [startRaw, rest] = rows[timingIndex].split('-->');
		const start = parseTimestamp(startRaw);
		const end = parseTimestamp(rest.trim().split(/\s+/)[0]);
		if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < MIN_CUE_SECONDS) {
			continue;
		}

		// Rows already emitted (the first row of a rolling cue) are skipped; the rest of the
		// cue, such as a manual caption split over two rows, becomes one line.
		const newRows: string[] = [];
		for (const row of rows.slice(timingIndex + 1)) {
			const text = cleanText(row);
			if (!text || text === lastText) continue;
			newRows.push(text);
			lastText = text;
		}
		if (newRows.length === 0) continue;

		const previous = lines[lines.length - 1];
		// A rolling cue's text is still being spoken until the next line starts.
		if (previous && previous.end > start) previous.end = start;
		lines.push({ start, end, text: newRows.join(' ') });
	}

	return lines;
}

export async function loadTranscript(
	videoId: string,
	caption: Captions,
	fallbackPatch?: FallbackPatches
): Promise<TranscriptLine[]> {
	const key = `${videoId}:${caption.label}`;
	const cached = cache.get(key);
	if (cached) return cached;

	const url = getCaptionUrl(caption, fallbackPatch);
	if (!url) throw new Error('No caption URL');

	const resp = await fetch(url);
	if (!resp.ok) throw new Error(`Caption request failed: ${resp.status}`);
	const body = await resp.text();
	// Invidious returns 200 with an HTML "Sorry" page when YouTube blocks it.
	if (!body.trimStart().startsWith('WEBVTT')) throw new Error('Caption response is not WebVTT');

	const lines = parseTranscript(body);
	cache.set(key, lines);
	return lines;
}

/** Index of the line being spoken at `time`, or of the last line before it; -1 before the first. */
export function findActiveIndex(lines: TranscriptLine[], time: number): number {
	let low = 0;
	let high = lines.length - 1;
	let result = -1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		if (lines[mid].start <= time) {
			result = mid;
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}
	return result;
}
