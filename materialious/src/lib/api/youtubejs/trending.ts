import { YTNodes } from 'youtubei.js';
import { getInnertube } from '.';
import type { PlaylistPageVideo, Video } from '../model';
import { invidiousItemSchema } from './schema';
import { getPlaylistYTjs } from './playlist';

// YouTube removed its Trending page (2025). These sources still carry
// region-specific "what's popular now" lists and work without Invidious.
export type TrendingCategory = 'music' | 'news' | 'sports';

// "100 video nhạc hàng đầu tại Việt Nam": YouTube Charts' weekly playlist.
const MUSIC_CHART_VN = 'PL4fGSI1pDJn4FPCRZtojwqQro5GPY6cuV';

// YouTube's News and Sports destination channels; their home tab follows
// the client's region (Settings > region).
const CATEGORY_CHANNELS: Record<Exclude<TrendingCategory, 'music'>, string> = {
	news: 'UCYfdidRxbB8Qhf0Nx7ioOYw',
	sports: 'UCEgdi0XIXXZ-qJOFPf4JSKw'
};

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<TrendingCategory, { at: number; items: (Video | PlaylistPageVideo)[] }>();

async function getChannelVideos(channelId: string): Promise<Video[]> {
	const innertube = await getInnertube();
	const channel = await innertube.getChannel(channelId);

	const videos: Video[] = [];
	const seen = new Set<string>();
	for (const node of channel.videos) {
		if (!node.is(YTNodes.Video)) continue;
		const video = invidiousItemSchema(node);
		if (video?.type !== 'video' || seen.has(video.videoId)) continue;
		seen.add(video.videoId);
		videos.push(video);
	}
	return videos;
}

export async function getTrendingYTjs(
	category: TrendingCategory
): Promise<(Video | PlaylistPageVideo)[]> {
	const cached = cache.get(category);
	if (cached && Date.now() - cached.at < CACHE_MS) return cached.items;

	const items =
		category === 'music'
			? (await getPlaylistYTjs(MUSIC_CHART_VN)).videos
			: await getChannelVideos(CATEGORY_CHANNELS[category]);

	cache.set(category, { at: Date.now(), items });
	return items;
}
