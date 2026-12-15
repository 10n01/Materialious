import { YTNodes, type Helpers } from 'youtubei.js';
import { getInnertube } from '.';
import type { Video } from '../model';
import { invidiousItemSchema } from './schema';

// YouTube removed its Trending page (2025). These sources still carry
// region-specific "what's popular now" lists and work without Invidious.
export type TrendingCategory = 'music' | 'news' | 'sports';

// "100 video nhạc hàng đầu tại Việt Nam": YouTube Charts' weekly playlist.
const MUSIC_CHART_VN = 'PL4fGSI1pDJn4FPCRZtojwqQro5GPY6cuV';

// YouTube's News destination channel; its home tab follows the client's
// region (Settings > region), e.g. Vietnamese news for VN.
const NEWS_CHANNEL = 'UCYfdidRxbB8Qhf0Nx7ioOYw';

// The Sports destination channel is global (mostly Latin American), so
// sports uses this week's most popular Vietnamese football videos instead.
const SPORTS_QUERY = 'bóng đá';

// Videos shown per tab.
const TAB_LIMIT = 20;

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

export async function getTrendingYTjs(category: TrendingCategory): Promise<Video[]> {
	const cached = cache.get(category);
	if (cached && Date.now() - cached.at < CACHE_MS) return cached.items;

	const all =
		category === 'music' ? await getMusic() : category === 'news' ? await getNews() : await getSports();
	const items = all.slice(0, TAB_LIMIT);

	cache.set(category, { at: Date.now(), items });
	return items;
}
