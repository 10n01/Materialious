import type { Captions, FallbackPatches } from '#lib/api/model';
import { getCaptionUrl } from '#lib/player/captions';

export interface TranscriptSentence {
	start: number;
	text: string;
	paragraph: number;
}

export interface Word {
	time: number;
	// When the word was last heard: its own time with per-word timing, else the cue end.
	end: number;
	text: string;
	// True for the first word of a caption cue.
	cueStart: boolean;
}

// Cues this short only repeat the previous line in YouTube's "rolling" auto-generated captions.
const MIN_CUE_SECONDS = 0.05;
export const SENTENCE_END = /[.?!…。？！]["'”’)\]]*$/;
// A sentence is cut at the next cue boundary once it gets this long (unpunctuated speech).
const MAX_SENTENCE_WORDS = 30;
const PARAGRAPH_PAUSE_SECONDS = 2;
const PARAGRAPH_MAX_SENTENCES = 5;
const PARAGRAPH_MAX_CHARS = 450;

const cache = new Map<string, TranscriptSentence[]>();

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

function cleanText(text: string): string {
	return text
		.replace(/<[^>]*>/g, '')
		.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (match) => entities[match] ?? match)
		// Some manual captions pad lines with zero-width spaces.
		.replace(/[\u200B-\u200D\uFEFF]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Turn WebVTT into a stream of timed words. YouTube's rolling auto-generated captions
 * repeat the previous row in every cue and carry per-word timing tags
 * (`word<00:00:01.240><c> next</c>`); repeated rows are skipped and the tags give each
 * word its own time. Rows without tags take the cue's start time.
 */
export function parseWords(vtt: string): Word[] {
	const words: Word[] = [];
	const blocks = vtt.replace(/\r/g, '').split(/\n{2,}/);
	let lastRow = '';
	let lastCue = '';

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

		// Styled captions can repeat a cue with the same timing and text (outline + fill).
		const cueRows = rows.slice(timingIndex + 1);
		const plainRows = cueRows.map(cleanText);
		const cueKey = `${start}|${end}|${plainRows.join('|')}`;
		if (cueKey === lastCue) continue;
		lastCue = cueKey;

		let cueStart = true;
		for (const [rowIndex, row] of cueRows.entries()) {
			const plain = plainRows[rowIndex];
			if (!plain || plain === lastRow) continue;
			lastRow = plain;

			let time = start;
			const timed = /<(?:\d{1,2}:)?\d{2}:\d{2}\.\d{3}>/.test(row);
			// Splitting on a capture group alternates text (even) and timestamps (odd).
			const parts = row.split(/<((?:\d{1,2}:)?\d{2}:\d{2}\.\d{3})>/);
			for (let i = 0; i < parts.length; i++) {
				if (i % 2 === 1) {
					time = parseTimestamp(parts[i]);
					continue;
				}
				for (const text of cleanText(parts[i]).split(' ')) {
					if (!text) continue;
					words.push({ time, end: timed ? time : end, text, cueStart });
					cueStart = false;
				}
			}
		}
	}

	return words;
}

/**
 * Group timed words into sentences (by punctuation, or by caption cue when the captions
 * have none) and sentences into paragraphs (by pauses and length), for a lecture-style
 * transcript.
 */
export function parseTranscript(vtt: string): TranscriptSentence[] {
	const words = parseWords(vtt);
	if (words.length === 0) return [];

	const punctuated = words.filter((word) => SENTENCE_END.test(word.text)).length;
	// Unpunctuated auto-generated captions (common outside English): one cue per sentence.
	const usePunctuation = punctuated * 40 >= words.length;

	const sentences: TranscriptSentence[] = [];
	let current: Word[] = [];
	let paragraph = 0;
	let paragraphSentences = 0;
	let paragraphChars = 0;
	let lastWordTime = -Infinity;

	const flush = () => {
		if (current.length === 0) return;
		const start = current[0].time;
		const text = current.map((word) => word.text).join(' ');
		if (
			sentences.length > 0 &&
			(start - lastWordTime >= PARAGRAPH_PAUSE_SECONDS ||
				paragraphSentences >= PARAGRAPH_MAX_SENTENCES ||
				paragraphChars + text.length > PARAGRAPH_MAX_CHARS)
		) {
			paragraph++;
			paragraphSentences = 0;
			paragraphChars = 0;
		}
		sentences.push({ start, text, paragraph });
		paragraphSentences++;
		paragraphChars += text.length;
		lastWordTime = current[current.length - 1].end;
		current = [];
	};

	for (const word of words) {
		const cutAtCue = usePunctuation ? current.length >= MAX_SENTENCE_WORDS : true;
		if (word.cueStart && cutAtCue) flush();
		current.push(word);
		if (usePunctuation && SENTENCE_END.test(word.text)) flush();
	}
	flush();

	return sentences;
}

// Sound tags of auto-generated captions ("[âm nhạc]", "[ca hát]"), whether in
// Vietnamese captions or translated from English ones.
const SOUND_TAG = /\[[^\]]*\]/g;

/** The sentences without sound tags; sentences left with no words are dropped. */
export function withoutSoundTags(sentences: TranscriptSentence[]): TranscriptSentence[] {
	return sentences
		.map((sentence) => ({
			...sentence,
			text: sentence.text.replace(SOUND_TAG, ' ').replace(/\s+/g, ' ').trim()
		}))
		.filter((sentence) => /[\p{L}\p{N}]/u.test(sentence.text));
}

export async function loadTranscript(
	videoId: string,
	caption: Captions,
	fallbackPatch?: FallbackPatches
): Promise<TranscriptSentence[]> {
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

	const sentences = parseTranscript(body);
	cache.set(key, sentences);
	return sentences;
}

/** Index of the sentence being spoken at `time`, or of the last one before it; -1 before the first. */
export function findActiveIndex(sentences: TranscriptSentence[], time: number): number {
	let low = 0;
	let high = sentences.length - 1;
	let result = -1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		if (sentences[mid].start <= time) {
			result = mid;
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}
	return result;
}
