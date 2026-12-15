import { get } from 'svelte/store';
import type { VideoPlay } from '../model';
import { buildPath, fetchErrorHandle } from './request';
import { getVideoYTjs } from '../youtubejs/video';
import { playerYouTubeJsFallback } from '#lib/store';
import { isUnrestrictedPlatform } from '#lib/backend';
import { associateAvatar } from '#lib/thumbnail';

const INVIDIOUS_TIMEOUT_MS = 8000;

export async function getVideoInvidious(
	videoId: string,
	local: boolean = false,
	fetchOptions?: RequestInit
): Promise<VideoPlay> {
	const path = buildPath(`videos/${videoId}`);
	path.searchParams.set('local', local.toString());

	const canFallback = get(playerYouTubeJsFallback) && isUnrestrictedPlatform();

	let resp: Response;
	try {
		// With a fallback available, don't wait forever on an unresponsive instance.
		const signal = canFallback
			? AbortSignal.any(
					[fetchOptions?.signal, AbortSignal.timeout(INVIDIOUS_TIMEOUT_MS)].filter(
						(s): s is AbortSignal => !!s
					)
				)
			: fetchOptions?.signal;
		resp = await fetch(path, { ...fetchOptions, signal });
	} catch (error) {
		// Instance unreachable or timed out: fall back to YouTube directly.
		if (!canFallback || fetchOptions?.signal?.aborted) throw error;
		console.warn('[Materialious] Invidious unreachable, using YouTube.js', error);
		return await getVideoYTjs(videoId);
	}

	if (!resp.ok && canFallback) {
		return await getVideoYTjs(videoId);
	} else {
		await fetchErrorHandle(resp);
	}

	const respJson = await resp.json();

	if (resp.ok) {
		await associateAvatar(respJson.authorId, respJson.authorThumbnails);
		if (Array.isArray(respJson.recommendedVideos)) {
			for (const rec of respJson.recommendedVideos) {
				if (!rec.type) rec.type = 'video';
			}
		}
	}

	return respJson;
}
