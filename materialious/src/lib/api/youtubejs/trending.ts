import Innertube, { UniversalCache, YTNodes, type Helpers } from 'youtubei.js';
import { USER_AGENT } from 'bgutils-js/utils';
import { getInnertube } from '.';
import type { Video } from '../model';
import { invidiousItemSchema } from './schema';

// YouTube removed its Trending page (2025). These sources still carry
// region-specific "what's popular now" lists and work without Invidious.
export type TrendingCategory = 'news' | 'finance' | 'music' | 'karaoke' | 'sports';

// "100 video nhạc hàng đầu tại Việt Nam": YouTube Charts' weekly playlist.
const MUSIC_CHART_VN = 'PL4fGSI1pDJn4FPCRZtojwqQro5GPY6cuV';

// News: this week's most viewed videos from major Vietnamese news outlets.
// (YouTube's News channel was mostly weather bulletins.) Searching an outlet's
// name for this week, by popularity, returns that outlet's own top videos.
const NEWS_OUTLETS = [
	'VTV24',
	'VTC NEWS',
	'Báo Tuổi Trẻ',
	'Báo Thanh Niên',
	'Tiền Phong TV',
	'ANTV - Truyền hình Công an Nhân dân',
	'HTV Tin Tức',
	'Báo Nhân Dân',
	'Báo Dân trí',
	'Báo Lao Động'
];
const PER_OUTLET = 2;
// Weather, world news and livestreams are left out: the tab is about Vietnam.
const NEWS_SKIP_TITLE =
	/thời tiết|không khí lạnh|rét đậm|rét hại|mưa lớn|bão số|dự báo|thế giới|quốc tế|\bnga\b|ukraine|israel|iran|trung đông|\bmỹ\b|trump|putin|trực tiếp|#shorts/i;

// The Sports destination channel is global (mostly Latin American), so
// sports uses this week's most popular Vietnamese football videos instead.
const SPORTS_QUERY = 'bóng đá';

// Finance: this week's top global market news, from global (US, English)
// YouTube rather than the user's region. These outlets also post politics and
// features, so only market topics are kept.
const FINANCE_OUTLETS = [
	'CNBC Television',
	'Bloomberg Television',
	'Yahoo Finance',
	'Reuters',
	'Financial Times',
	'The Wall Street Journal',
	'Fox Business',
	'CNBC',
	'Bloomberg Podcasts',
	'Kitco NEWS',
	'Schwab Network'
];
const FINANCE_TOPIC =
	/\b(stocks?|markets?|wall street|fed|federal reserve|powell|interest rates?|rate (cut|hike)s?|inflation|cpi|recession|economy|economic|gdp|jobs report|earnings|dow|s&p|nasdaq|bonds?|yields?|treasur(y|ies)|dollar|currenc(y|ies)|oil|gold|silver|bitcoin|crypto|banks?|banking|investors?|investing|ipo|bull|bear|rally|sell-?off|crash|bubble|tariffs?|trade war|nvidia|tesla|apple|microsoft|amazon|valuation|hedge fund|private credit|debt|mortgage)\b/i;

// Karaoke: the most played Vietnamese karaoke videos of any age, from several
// searches merged ("karaoke 6 số" mostly returns lottery streams).
const KARAOKE_QUERIES = [
	'karaoke beat chuẩn',
	'karaoke',
	'karaoke tone nam',
	'karaoke tone nữ',
	'karaoke song ca'
];
const KARAOKE_PER_CHANNEL = 3;
const VIETNAMESE_LETTERS = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;

// Videos shown per tab, and the oldest publish age kept (none: any age).
const TAB_LIMIT: Record<TrendingCategory, number> = {
	news: 12,
	finance: 12,
	music: 20,
	karaoke: 20,
	sports: 12
};
// Music: under 3 months ("2 months ago" is kept, "3 months ago" is not).
const MAX_AGE_DAYS: Record<TrendingCategory, number | undefined> = {
	news: 31,
	finance: 31,
	music: 89,
	karaoke: undefined,
	sports: 31
};

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<TrendingCategory, { at: number; items: Video[] }>();

function toVideo(node: Helpers.YTNode): Video | undefined {
	const video = invidiousItemSchema(node);
	if (video?.type !== 'video' || !video.videoId) return undefined;

	// Playlist lockups list the channel on the first row and
	// "views • published" on the second; the shared schema assumes one row.
	if (node.is(YTNodes.LockupView)) {
		const rows = node.metadata?.metadata?.metadata_rows ?? [];
		if (rows.length >= 2) {
			video.author = rows[0]?.metadata_parts?.[0]?.text?.text ?? '';
			video.viewCountText = rows[1]?.metadata_parts?.[0]?.text?.text ?? '';
			video.publishedText = rows[1]?.metadata_parts?.[1]?.text?.text ?? '';
		}
	}
	return video;
}

const DAYS_PER_UNIT: [RegExp, number][] = [
	[/^(mo|months?|tháng)$/, 30],
	[/^(s|secs?|seconds?|giây)$/, 0],
	[/^(m|mins?|minutes?|phút)$/, 0],
	[/^(h|hrs?|hours?|giờ)$/, 0],
	[/^(d|days?|ngày)$/, 1],
	[/^(w|wks?|weeks?|tuần)$/, 7],
	[/^(y|yrs?|years?|năm)$/, 365]
];

/** Age in days from "11d ago", "3 weeks ago", "Streamed 2w ago", "1 tháng trước"… */
function ageInDays(text: string): number | undefined {
	const match = text.toLowerCase().match(/(\d+)\s*(\p{L}+)/u);
	if (!match) return undefined;
	const unit = DAYS_PER_UNIT.find(([pattern]) => pattern.test(match[2]));
	return unit ? Number(match[1]) * unit[1] : undefined;
}

/** Videos with an unknown publish time are left out too. */
function isRecent(video: Video, maxAgeDays: number): boolean {
	const age = ageInDays(video.publishedText ?? '');
	return age !== undefined && age <= maxAgeDays;
}

function uniqueVideos(nodes: Iterable<Helpers.YTNode>): Video[] {
	const videos: Video[] = [];
	const seen = new Set<string>();
	for (const node of nodes) {
		const video = toVideo(node);
		if (!video || seen.has(video.videoId)) continue;
		seen.add(video.videoId);
		videos.push(video);
	}
	return videos;
}

async function getMusic(): Promise<Video[]> {
	const innertube = await getInnertube();
	const playlist = await innertube.getPlaylist(MUSIC_CHART_VN);
	return uniqueVideos(playlist.items);
}

/**
 * An outlet's most viewed videos this week: searching its name for this week by
 * popularity returns mostly its own videos; others are dropped.
 */
async function getOutletTopVideos(
	innertube: Innertube,
	outlet: string,
	keepTitle: (title: string) => boolean
): Promise<Video[]> {
	try {
		const search = await innertube.search(outlet, {
			type: 'video',
			upload_date: 'week',
			prioritize: 'popularity'
		});
		return uniqueVideos(search.results)
			.filter(
				(video) =>
					video.author.trim().toLowerCase() === outlet.toLowerCase() &&
					video.lengthSeconds > 60 &&
					keepTitle(video.title) &&
					!/streamed|trực tiếp/i.test(video.publishedText ?? '')
			)
			.slice(0, PER_OUTLET);
	} catch (error) {
		console.warn('[Materialious] Trending outlet failed', outlet, error);
		return [];
	}
}

async function getTopFromOutlets(
	innertube: Innertube,
	outlets: string[],
	keepTitle: (title: string) => boolean
): Promise<Video[]> {
	const perOutlet = await Promise.all(
		outlets.map((outlet) => getOutletTopVideos(innertube, outlet, keepTitle))
	);
	return perOutlet.flat().sort((a, b) => (b.viewCount ?? 0) - (a.viewCount ?? 0));
}

async function getNews(): Promise<Video[]> {
	return getTopFromOutlets(
		await getInnertubeFor('VN', 'vi'),
		NEWS_OUTLETS,
		(title) => !NEWS_SKIP_TITLE.test(title)
	);
}

async function getSports(): Promise<Video[]> {
	const innertube = await getInnertube();
	const search = await innertube.search(SPORTS_QUERY, {
		type: 'video',
		upload_date: 'week',
		prioritize: 'popularity'
	});
	const nodes = [...search.results];
	if (uniqueVideos(nodes).length < TAB_LIMIT.sports && search.has_continuation) {
		nodes.push(...(await search.getContinuation()).results);
	}
	return uniqueVideos(nodes);
}

const sessions = new Map<string, Promise<Innertube>>();

/**
 * A session for a fixed region and language. News needs Vietnamese: with the
 * app's default (English) session YouTube auto-translates the titles, and the
 * title filters no longer match.
 */
function getInnertubeFor(location: string, lang: string): Promise<Innertube> {
	const key = `${location}:${lang}`;
	let session = sessions.get(key);
	if (!session) {
		session = Innertube.create({
			fetch: fetch,
			cache: new UniversalCache(true),
			location,
			lang,
			user_agent: USER_AGENT
		});
		session.catch(() => sessions.delete(key));
		sessions.set(key, session);
	}
	return session;
}

async function getFinance(): Promise<Video[]> {
	return getTopFromOutlets(await getInnertubeFor('US', 'en'), FINANCE_OUTLETS, (title) =>
		FINANCE_TOPIC.test(title)
	);
}

async function getKaraoke(): Promise<Video[]> {
	const innertube = await getInnertubeFor('VN', 'vi');
	const pages = await Promise.all(
		KARAOKE_QUERIES.map((query) =>
			innertube
				.search(query, { type: 'video', prioritize: 'popularity' })
				.then((search) => uniqueVideos(search.results))
				.catch((error) => {
					console.warn('[Materialious] Trending karaoke search failed', query, error);
					return [] as Video[];
				})
		)
	);

	const videos: Video[] = [];
	const seen = new Set<string>();
	const perChannel = new Map<string, number>();
	const byViews = pages.flat().sort((a, b) => (b.viewCount ?? 0) - (a.viewCount ?? 0));
	for (const video of byViews) {
		if (seen.has(video.videoId)) continue;
		seen.add(video.videoId);
		// A sung-along song: Vietnamese title, normal song length, no kids' or school songs.
		if (
			!/karaoke/i.test(video.title) ||
			!VIETNAMESE_LETTERS.test(video.title) ||
			/#shorts|thiếu nhi|lớp \d/i.test(video.title) ||
			video.lengthSeconds < 90 ||
			video.lengthSeconds > 900
		) {
			continue;
		}
		const channel = video.authorId || video.author;
		const count = perChannel.get(channel) ?? 0;
		if (count >= KARAOKE_PER_CHANNEL) continue;
		perChannel.set(channel, count + 1);
		videos.push(video);
	}
	return videos;
}

const SOURCES: Record<TrendingCategory, () => Promise<Video[]>> = {
	news: getNews,
	finance: getFinance,
	music: getMusic,
	karaoke: getKaraoke,
	sports: getSports
};

export async function getTrendingYTjs(category: TrendingCategory): Promise<Video[]> {
	const cached = cache.get(category);
	if (cached && Date.now() - cached.at < CACHE_MS) return cached.items;

	const all = await SOURCES[category]();
	const maxAgeDays = MAX_AGE_DAYS[category];
	const recent =
		maxAgeDays === undefined ? all : all.filter((video) => isRecent(video, maxAgeDays));
	const items = recent.slice(0, TAB_LIMIT[category]);

	cache.set(category, { at: Date.now(), items });
	return items;
}
