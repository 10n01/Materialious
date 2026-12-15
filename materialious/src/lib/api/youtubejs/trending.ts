import Innertube, { UniversalCache, YTNodes, type Helpers } from 'youtubei.js';
import { USER_AGENT } from 'bgutils-js/utils';
import { getInnertube } from '.';
import type { Video } from '../model';
import { invidiousItemSchema } from './schema';

// YouTube removed its Trending page (2025). These sources still carry
// region-specific "what's popular now" lists and work without Invidious.
export type TrendingCategory = 'news' | 'music' | 'sports' | 'finance';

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

// Videos shown per tab; none older than about a month.
const TAB_LIMIT = 12;
const MAX_AGE_DAYS = 31;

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
function isRecent(video: Video): boolean {
	const age = ageInDays(video.publishedText ?? '');
	return age !== undefined && age <= MAX_AGE_DAYS;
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
		await getInnertube(),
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
	if (uniqueVideos(nodes).length < TAB_LIMIT && search.has_continuation) {
		nodes.push(...(await search.getContinuation()).results);
	}
	return uniqueVideos(nodes);
}

let globalInnertube: Innertube | undefined;

async function getGlobalInnertube(): Promise<Innertube> {
	globalInnertube ??= await Innertube.create({
		fetch: fetch,
		cache: new UniversalCache(true),
		location: 'US',
		lang: 'en',
		user_agent: USER_AGENT
	});
	return globalInnertube;
}

async function getFinance(): Promise<Video[]> {
	return getTopFromOutlets(await getGlobalInnertube(), FINANCE_OUTLETS, (title) =>
		FINANCE_TOPIC.test(title)
	);
}

const SOURCES: Record<TrendingCategory, () => Promise<Video[]>> = {
	news: getNews,
	music: getMusic,
	sports: getSports,
	finance: getFinance
};

export async function getTrendingYTjs(category: TrendingCategory): Promise<Video[]> {
	const cached = cache.get(category);
	if (cached && Date.now() - cached.at < CACHE_MS) return cached.items;

	const all = await SOURCES[category]();
	const items = all.filter(isRecent).slice(0, TAB_LIMIT);

	cache.set(category, { at: Date.now(), items });
	return items;
}
