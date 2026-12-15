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

// YouTube's News destination channel; its home tab follows the client's
// region (Settings > region), e.g. Vietnamese news for VN.
const NEWS_CHANNEL = 'UCYfdidRxbB8Qhf0Nx7ioOYw';

// The Sports destination channel is global (mostly Latin American), so
// sports uses this week's most popular Vietnamese football videos instead.
const SPORTS_QUERY = 'bóng đá';

// Finance comes from global (US, English) YouTube, not the user's region.
const FINANCE_QUERY = 'financial news';
const FINANCE_PER_CHANNEL = 2;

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

async function getNews(): Promise<Video[]> {
	const innertube = await getInnertube();
	const channel = await innertube.getChannel(NEWS_CHANNEL);
	return uniqueVideos(channel.videos);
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
	const innertube = await getGlobalInnertube();
	let search = await innertube.search(FINANCE_QUERY, {
		type: 'video',
		upload_date: 'month',
		prioritize: 'popularity'
	});

	const videos: Video[] = [];
	const perChannel = new Map<string, number>();
	for (let page = 0; page < 3; page++) {
		for (const video of uniqueVideos(search.results)) {
			// Skip livestream replays; keep a mix of channels.
			if (video.publishedText?.startsWith('Streamed') || videos.some((v) => v.videoId === video.videoId)) continue;
			const count = perChannel.get(video.authorId || video.author) ?? 0;
			if (count >= FINANCE_PER_CHANNEL) continue;
			perChannel.set(video.authorId || video.author, count + 1);
			videos.push(video);
		}
		if (videos.filter(isRecent).length >= TAB_LIMIT || !search.has_continuation) break;
		search = await search.getContinuation();
	}
	return videos;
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
