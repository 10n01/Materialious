// History entries saved before they kept a view count and publish date get them
// here, while the History page is open: one video at a time, 3 s apart, so YouTube
// doesn't take the requests for automated queries. Each video is asked once (the
// result is stored); any error stops the run until the page is opened again.

import { get } from 'svelte/store';
import { localDb } from '#lib/dexie';
import { isMaterialiousAccountActive } from '#lib/backend';
import { watchHistoryEnabledStore } from '#lib/store';
import { getInnertube } from '#lib/api/youtubejs/index';
import type { VideoWatchHistory } from '#lib/api/model';

const GAP_MS = 3000;

type CardDetails = Pick<VideoWatchHistory, 'viewCount' | 'published' | 'publishedText'>;

export function needsCardDetails(video: VideoWatchHistory): boolean {
	return video.viewCount === undefined && video.published === undefined;
}

async function fetchCardDetails(videoId: string): Promise<CardDetails> {
	const innertube = await getInnertube();
	const info = await innertube.getBasicInfo(videoId);
	const publishDate = Date.parse(info.basic_info.publish_date ?? '');
	return {
		viewCount: Number(info.basic_info.view_count ?? 0),
		published: Number.isFinite(publishDate) ? Math.floor(publishDate / 1000) : 0,
		publishedText: ''
	};
}

/**
 * Fills in the cards of `videos` that lack details, calling `onDetails` for each.
 * Returns a function that stops the run (call it when leaving the page).
 */
export function backfillHistoryCards(
	videos: VideoWatchHistory[],
	onDetails: (videoId: string, details: CardDetails) => void
): () => void {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	if (isMaterialiousAccountActive() || !get(watchHistoryEnabledStore)) return () => {};

	const queue = videos.filter(needsCardDetails).map((video) => video.videoId);

	const wait = () =>
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, GAP_MS);
		});

	(async () => {
		for (const videoId of queue) {
			if (stopped) return;
			let details: CardDetails;
			try {
				details = await fetchCardDetails(videoId);
			} catch (error) {
				console.warn('[history] stopped filling in cards:', error);
				return;
			}
			if (stopped) return;
			// The entry may have been deleted meanwhile: update() then changes nothing.
			if ((await localDb.watchHistory.update(videoId, details)) > 0) onDetails(videoId, details);
			await wait();
		}
	})();

	return () => {
		stopped = true;
		clearTimeout(timer);
	};
}
