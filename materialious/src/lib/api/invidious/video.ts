import type { VideoPlay } from '../model';
import { buildPath, fetchErrorHandle } from './request';
import { getVideoYTjs } from '../youtubejs/video';
import { canFallbackToYTjs, withInvidiousTimeout } from '../misc';
import { associateAvatar } from '#lib/thumbnail';

export async function getVideoInvidious(
	videoId: string,
	local: boolean = false,
	fetchOptions?: RequestInit
): Promise<VideoPlay> {
	const path = buildPath(`videos/${videoId}`);
	path.searchParams.set('local', local.toString());

	const canFallback = canFallbackToYTjs();

	let resp: Response;
	try {
		resp = await fetch(path, withInvidiousTimeout(fetchOptions));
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
