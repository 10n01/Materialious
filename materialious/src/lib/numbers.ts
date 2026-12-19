import humanNumber from 'human-number';

export function extractNumber(input: string): number {
	const digits = input.replace(/\D+/g, '');
	return digits === '' ? NaN : Number(digits);
}

export function numberWithCommas(number: number) {
	if (typeof number === 'undefined') return;
	return number.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function cleanNumber(number: number): string {
	return humanNumber(number, (number: number) =>
		Number.parseFloat(number.toString()).toFixed(1)
	).replace('.0', '');
}

const COUNT_SUFFIX: [RegExp, number][] = [
	[/^(k|n|nghìn|ngàn)$/, 1e3],
	[/^(m|tr|triệu)$/, 1e6],
	[/^(b|t|tỷ)$/, 1e9]
];

/** Count from "10M views", "2.6M", "3,5 Tr lượt xem", "12.345 lượt xem"… (0 when none). */
export function parseCount(text: string): number {
	const match = text.toLowerCase().match(/([\d.,]+)\s*(\p{L}*)/u);
	if (!match) return 0;
	const suffix = COUNT_SUFFIX.find(([pattern]) => pattern.test(match[2]));
	// With a suffix the separator is decimal ("2.6M", "3,5 Tr"); without one it groups thousands.
	const number = suffix
		? Number(match[1].replace(',', '.'))
		: Number(match[1].replace(/[.,]/g, ''));
	return Number.isFinite(number) ? number * (suffix?.[1] ?? 1) : 0;
}

const compactEnglish = new Intl.NumberFormat('en', { notation: 'compact' });

/** "1.5M", "425K": English like the dates shown beside it, whatever the TV's language. */
export function compactNumber(number: number): string {
	return compactEnglish.format(number);
}

export function videoLength(lengthSeconds: number): string {
	const hours = Math.floor(lengthSeconds / 3600);
	let minutes: number | string = Math.floor((lengthSeconds % 3600) / 60);
	let seconds: number | string = Math.round(lengthSeconds % 60);

	if (seconds === 60) {
		seconds = 0;
		minutes = Number(minutes) + 1;
	}

	if (minutes < 10) {
		minutes = `0${minutes}`;
	}

	if (seconds < 10) {
		seconds = `0${seconds}`;
	}

	if (hours !== 0) {
		return `${hours}:${minutes}:${seconds}`;
	} else {
		return `${minutes}:${seconds}`;
	}
}
