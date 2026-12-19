import {
	getComments,
	getPersonalPlaylists,
	getVideoPage,
	continueVideoPlayer,
	saveWatchHistory,
	historyExcludedVideoIds,
	pendingHistorySeconds
} from '#lib/api/index';
import { loadEntirePlaylist } from '#lib/playlist';
import {
	deArrowEnabledStore,
	invidiousAuthStore,
	playerProxyVideosStore,
	playerState,
	returnYTDislikesInstanceStore,
	returnYtDislikesStore
} from '#lib/store';
import { parseDescription } from '#lib/description';
import { error } from '@sveltejs/kit';
import { get } from 'svelte/store';
import { getDislikesRYD } from './api/ytd';
import { getDeArrow } from './api/dearrow';
import type { VideoPlay } from './api/model';

type SearchParamsSource = { searchParams: Pick<URLSearchParams, 'get'> };

let historyDelay: { videoId: string; seconds: number } | undefined;

/** The next watch page opened for this video goes to history only after this many
 *  seconds of playback. */
export function delayHistoryFor(videoId: string, seconds: number) {
	historyDelay = { videoId, seconds };
}

/** Shorts are vertical and at most 3 minutes long. */
function isShortVideo(video: VideoPlay): boolean {
	if (video.liveNow || video.lengthSeconds > 180) return false;
	return [...(video.adaptiveFormats ?? []), ...(video.formatStreams ?? [])].some((format) => {
		const [width, height] = (format.size ?? '').split('x').map(Number);
		return width > 0 && height > width;
	});
}

function hasFormatSizes(video: VideoPlay): boolean {
	return [...(video.adaptiveFormats ?? []), ...(video.formatStreams ?? [])].some(
		(format) => !!format.size
	);
}

function recordWatchHistory(video: VideoPlay, delaySeconds: number) {
	if (isShortVideo(video)) {
		historyExcludedVideoIds.add(video.videoId);
		pendingHistorySeconds.delete(video.videoId);
		return;
	}
	if (delaySeconds > 0) {
		historyExcludedVideoIds.add(video.videoId);
		pendingHistorySeconds.set(video.videoId, delaySeconds);
		return;
	}
	historyExcludedVideoIds.delete(video.videoId);
	pendingHistorySeconds.delete(video.videoId);
	saveWatchHistory(video);
}

export async function getWatchPage(
	videoId: string,
	url: SearchParamsSource,
	options: { deferHistory?: boolean } = {}
) {
	const historyDelaySeconds = historyDelay?.videoId === videoId ? historyDelay.seconds : 0;
	historyDelay = undefined;

	const playerStateRetrieved = get(playerState);

	let video: VideoPlay;

	if (playerStateRetrieved && playerStateRetrieved.data.video.videoId === videoId) {
		video = playerStateRetrieved.data.video;
	} else {
		try {
			video = await getVideoPage(videoId, get(playerProxyVideosStore), { priority: 'high' });
		} catch (errorMessage: any) {
			error(500, errorMessage);
		}
	}

	// Without format sizes (YouTube.js page data) a Short can't be told
	// apart yet; getWatchDetails records it once the player data is in.
	if (!options.deferHistory || hasFormatSizes(video)) {
		recordWatchHistory(video, historyDelaySeconds);
	}

	if (get(deArrowEnabledStore)) {
		try {
			const deArrow = await getDeArrow(videoId, { priority: 'low' });
			for (const title of deArrow.titles) {
				if (title.locked || title.votes > 0 || !title.original) {
					video = {
						...video,
						title: title.title.replace('>', '')
					};
					break;
				}
			}
		} catch {
			// Continue regardless of error.
		}
	}

	let comments;
	try {
		comments = video.liveNow ? null : getComments(videoId, { sort_by: 'top' }, { priority: 'low' });
	} catch {
		comments = null;
	}

	return {
		video: video,
		content: parseDescription(video.videoId, video.descriptionHtml, video.fallbackPatch),
		playlistId: url.searchParams.get('playlist'),
		historyDelaySeconds,
		streamed: {
			comments: comments
		}
	};
}

export async function getWatchPlayer(videoId: string, url: SearchParamsSource) {
	const playlistId = url.searchParams.get('playlist');

	if (playlistId) {
		await loadEntirePlaylist(playlistId);
	}

	let personalPlaylists;
	if (get(invidiousAuthStore)) {
		personalPlaylists = getPersonalPlaylists({ priority: 'low' });
	} else {
		personalPlaylists = null;
	}

	let returnYTDislikes;
	const returnYTDislikesInstance = get(returnYTDislikesInstanceStore);
	if (returnYTDislikesInstance && returnYTDislikesInstance !== '') {
		try {
			returnYTDislikes = get(returnYtDislikesStore)
				? getDislikesRYD(videoId, { priority: 'low' })
				: null;
		} catch {
			// Continue regardless of error
		}
	}

	const playerData = await continueVideoPlayer(videoId);

	return {
		playerData,
		personalPlaylists,
		returnYTDislikes,
		playlistId
	};
}

export type WatchDetails = Awaited<ReturnType<typeof getWatchDetails>>;

export async function getWatchDetails(videoId: string, url: SearchParamsSource) {
	const page = await getWatchPage(videoId, url, { deferHistory: true });
	const historyRecorded = hasFormatSizes(page.video);
	const player = await getWatchPlayer(videoId, url);

	if (player.playerData) {
		page.video.dashUrl = player.playerData.dashUrl ?? page.video.dashUrl;
		page.video.adaptiveFormats = player.playerData.adaptiveFormats;
		page.video.captions = player.playerData.captions;
		page.video.hlsUrl = player.playerData.hlsUrl ?? page.video.hlsUrl;
		page.video.ytjs = player.playerData.ytjs;
	}

	if (!historyRecorded) recordWatchHistory(page.video, page.historyDelaySeconds);

	return {
		video: page.video,
		content: page.content,
		playlistId: page.playlistId,
		streamed: {
			personalPlaylists: player.personalPlaylists,
			returnYTDislikes: player.returnYTDislikes,
			comments: page.streamed.comments
		}
	};
}
