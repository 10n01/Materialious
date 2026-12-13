import { parseWords, SENTENCE_END, type Word } from '#lib/player/transcript';

// YouTube's auto-generated captions "roll up": every cue shows the previous line above
// the one being spoken, so the top line is always speech that has already passed. This
// rebuilds them as "pop-on" subtitles, like in a cinema: a block of one or two lines
// that appears when its first word is spoken and is replaced as a whole by the next one.

const MAX_LINE_CHARS = 42;
const MAX_CUE_CHARS = MAX_LINE_CHARS * 2;
const MAX_CUE_SECONDS = 6;
// A pause this long between two words starts a new subtitle.
const PAUSE_SECONDS = 1.2;
// A sentence end closes the subtitle once it has this much text.
const MIN_SENTENCE_CHARS = 15;
// A comma closes a long subtitle, so the break falls on a phrase boundary.
const COMMA_BREAK_CHARS = 55;
// How long a subtitle stays after its last word starts, unless the next one comes first.
const LINGER_SECONDS = 1.2;
const MIN_CUE_SECONDS = 1;

// Per-word timing tags (`<00:00:01.240><c>`) only appear in rolling auto-generated captions.
const WORD_TIMING = /<(?:\d{1,2}:)?\d{2}:\d{2}\.\d{3}><c>/;

function formatTimestamp(seconds: number): string {
	const ms = Math.max(0, Math.round(seconds * 1000));
	const h = Math.floor(ms / 3_600_000);
	const m = Math.floor((ms % 3_600_000) / 60_000);
	const s = Math.floor((ms % 60_000) / 1000);
	const pad = (value: number, size = 2) => String(value).padStart(size, '0');
	return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

function escapeText(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Split into two lines of similar length at a space, when it does not fit on one. */
export function balanceLines(text: string): string {
	if (text.length <= MAX_LINE_CHARS) return text;
	let best = -1;
	let bestLength = Infinity;
	for (let i = text.indexOf(' '); i !== -1; i = text.indexOf(' ', i + 1)) {
		const longest = Math.max(i, text.length - i - 1);
		if (longest < bestLength) {
			best = i;
			bestLength = longest;
		}
	}
	return best === -1 ? text : `${text.slice(0, best)}\n${text.slice(best + 1)}`;
}

function groupWords(words: Word[]): Word[][] {
	const groups: Word[][] = [];
	let current: Word[] = [];
	let length = 0;

	const flush = () => {
		if (current.length > 0) groups.push(current);
		current = [];
		length = 0;
	};

	for (const word of words) {
		if (current.length > 0) {
			const previous = current[current.length - 1];
			if (
				word.time - previous.time >= PAUSE_SECONDS ||
				length + 1 + word.text.length > MAX_CUE_CHARS ||
				word.time - current[0].time > MAX_CUE_SECONDS
			) {
				flush();
			}
		}
		current.push(word);
		length += (length > 0 ? 1 : 0) + word.text.length;
		if (
			(SENTENCE_END.test(word.text) && length >= MIN_SENTENCE_CHARS) ||
			(/[,;:]$/.test(word.text) && length >= COMMA_BREAK_CHARS)
		) {
			flush();
		}
	}
	flush();
	return groups;
}

/**
 * Rebuild rolling auto-generated captions as pop-on subtitles (WebVTT). Returns null for
 * captions that are not rolling (manual captions), which are shown as they are.
 */
export function toPopOnCaptions(vtt: string): string | null {
	if (!WORD_TIMING.test(vtt)) return null;
	const groups = groupWords(parseWords(vtt));
	if (groups.length === 0) return null;

	const cues: string[] = ['WEBVTT', ''];
	groups.forEach((group, index) => {
		const start = group[0].time;
		const lastWord = group[group.length - 1];
		const nextStart = groups[index + 1]?.[0].time ?? Infinity;
		let end = Math.min(nextStart, Math.max(lastWord.end, lastWord.time) + LINGER_SECONDS);
		end = Math.max(end, Math.min(nextStart, start + MIN_CUE_SECONDS));
		// Words of rows without timing tags end with their cue, which can be long.
		end = Math.min(end, start + MAX_CUE_SECONDS + LINGER_SECONDS);
		if (end <= start) return;
		const text = group.map((word) => word.text).join(' ');
		cues.push(`${formatTimestamp(start)} --> ${formatTimestamp(end)}`);
		cues.push(escapeText(balanceLines(text)), '');
	});
	return cues.join('\n');
}
