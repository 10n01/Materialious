import { get } from 'svelte/store';
import type { PlaylistPageVideo, VideoPlay } from '#lib/api/model';
import {
	playerAutoplayNextByDefaultStore,
	activeCaptionTrack,
	playerAudioLanguage,
	playerAudioOptions,
	playerDefaultLanguage,
	playerDefaultQualityStore,
	playerPlaylistHistory,
	playerState,
	playlistSettingsStore
} from '#lib/store';
import { goto } from '$app/navigation';
import { resolveWatchPath } from '#lib/paths';
import { loadEntirePlaylist } from '#lib/playlist';
import { isAndroidTv, unsafeRandomItem } from '#lib/utils';
import { isItemFiltered } from '#lib/filtering/index';
import type shaka from 'shaka-player/dist/shaka-player.ui';
import ISO6391 from 'iso-639-1';
import { selectTextTrack } from '#lib/components/player/ClosedCaptions.svelte';

export const playbackRates = [
	0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4
];
export const playerDoubleTapSeek = 10.0;

/** Shorts don't belong in recommendations, even while watching a Short. */
export function isShortRecommendation(video: { type?: string; lengthSeconds?: number }): boolean {
	if (video.type === 'shortVideo') return true;
	const length = video.lengthSeconds ?? 0;
	return length > 0 && length <= 60;
}

export function goToPreviousVideo(playlistId: string | null) {
	const previousVideos = get(playerPlaylistHistory);
	if (previousVideos.length > 1) {
		playerState.set(undefined);

		goto(resolveWatchPath(previousVideos[1], playlistId ?? undefined));
		delete previousVideos[1];
	}
}

export async function goToNextVideo(video: VideoPlay, playlistId: string | null) {
	if (!playlistId) {
		if (get(playerAutoplayNextByDefaultStore)) {
			const nextVideo = video.recommendedVideos.find(
				(v) => !isItemFiltered(v) && !isShortRecommendation(v)
			);
			if (nextVideo) {
				goto(resolveWatchPath(nextVideo.videoId), {
					replace: isAndroidTv()
				});
			}
		}
		return;
	}

	playerState.set(undefined);

	const playlist = await loadEntirePlaylist(playlistId);
	const playlistVideoIds = playlist.videos.map((value) => {
		return value.videoId;
	});

	let goToVideo: PlaylistPageVideo | undefined;

	const shufflePlaylist = get(playlistSettingsStore)[playlistId]?.shuffle ?? false;
	const loopPlaylist = get(playlistSettingsStore)[playlistId]?.loop ?? false;

	if (shufflePlaylist) {
		goToVideo = unsafeRandomItem(playlist.videos);
	} else {
		const currentVideoIndex = playlistVideoIds.indexOf(video.videoId);
		const newIndex = currentVideoIndex + 1;
		if (currentVideoIndex !== -1 && newIndex < playlistVideoIds.length) {
			goToVideo = playlist.videos[newIndex];
		} else if (loopPlaylist) {
			// Loop playlist on end
			goToVideo = playlist.videos[0];
		}
	}

	if (typeof goToVideo !== 'undefined') {
		goto(resolveWatchPath(goToVideo.videoId, playlistId), {
			replace: isAndroidTv()
		});
	}
}

export function restoreQualityPreference(player: shaka.Player) {
	const numericValue = parseInt(get(playerDefaultQualityStore), 10);

	if (isNaN(numericValue)) {
		player.configure({ abr: { enabled: true } });
		return;
	}

	// Get video-only variant tracks
	const tracks = player.getVariantTracks().filter((t) => t.height !== null);

	// Sort by resolution descending
	const sortedTracks = tracks.sort((a, b) => (b.height as number) - (a.height as number));

	// Try exact match
	let selectedTrack = sortedTracks.find((t) => t.height === numericValue);

	// Try next best (lower than target)
	if (!selectedTrack) {
		selectedTrack = sortedTracks.find((t) => (t.height as number) < numericValue);
	}

	// Try next higher
	if (!selectedTrack) {
		selectedTrack = sortedTracks.find((t) => (t.height as number) > numericValue);
	}

	if (selectedTrack) {
		player.configure({ abr: { enabled: false } });
		player.selectVariantTrack(selectedTrack, true);
	} else {
		player.configure({ abr: { enabled: true } });
	}
}

type AudioTrack = ReturnType<shaka.Player['getAudioTracks']>[number];

// Best quality first: Opus, then highest bandwidth.
function sortTracks(tracks: AudioTrack[]): AudioTrack[] {
	return [...tracks].sort((a, b) => {
		const aOpus = a.codecs?.toLowerCase().includes('opus') ? 1 : 0;
		const bOpus = b.codecs?.toLowerCase().includes('opus') ? 1 : 0;
		if (aOpus !== bOpus) return bOpus - aOpus;
		return (b.bandwidth || 0) - (a.bandwidth || 0);
	});
}

// The Shaka player of the video being watched, for controls outside Player.svelte.
let currentPlayer: shaka.Player | null = null;

export function setCurrentPlayer(player: shaka.Player) {
	currentPlayer = player;
}

export function clearCurrentPlayer(player: shaka.Player | undefined) {
	if (currentPlayer !== player) return;
	currentPlayer = null;
	playerAudioLanguage.set(null);
	playerAudioOptions.set([]);
}

/** Publish the audio language being played and the languages available. */
export function publishAudioState(player: shaka.Player) {
	const tracks = player.getAudioTracks();
	playerAudioLanguage.set(tracks.find((track) => track.active)?.language || null);

	const options = new Map<string, boolean>();
	for (const track of tracks) {
		if (!track.language) continue;
		options.set(track.language, (options.get(track.language) ?? false) || track.roles.includes('main'));
	}
	playerAudioOptions.set([...options].map(([language, original]) => ({ language, original })));
}

/** Switch the current video's audio to the original track, or to a language (e.g. "vi"). */
export function selectAudio(choice: 'original' | string): boolean {
	if (!currentPlayer) return false;
	const tracks = currentPlayer.getAudioTracks();
	const matching =
		choice === 'original'
			? tracks.filter((track) => track.roles.includes('main'))
			: tracks.filter((track) => track.language.toLowerCase().split('-')[0] === choice);
	const track = sortTracks(matching)[0];
	if (!track) return false;
	currentPlayer.selectAudioTrack(track);
	publishAudioState(currentPlayer);
	return true;
}

export function restoreDefaultLanguage(player: shaka.Player) {
	const allTracks = player.getAudioTracks();

	if (!get(playerDefaultLanguage) || get(playerDefaultLanguage) === 'original') {
		const mainTracks = sortTracks(allTracks.filter(({ roles }) => roles.includes('main')));
		const audioTrack = mainTracks[0] ?? sortTracks(allTracks)[0];
		if (audioTrack !== undefined) {
			player.selectAudioTrack(audioTrack);
			return;
		}
	} else if (get(playerDefaultLanguage)) {
		const langCode = ISO6391.getCode(get(playerDefaultLanguage));
		const langTracks = sortTracks(allTracks.filter((audioTrack) => audioTrack.language.startsWith(langCode)));
		const audioTrack = langTracks[0];

		if (audioTrack) {
			player.selectAudioTrack(audioTrack);
		}
	}
}

export function toggleSubtitles() {
	const active = get(activeCaptionTrack);

	if (active !== null) {
		// Subtitles currently visible -> turn them off.
		activeCaptionTrack.set(null);
		return;
	}

	// Subtitles hidden -> enable the default track (preferred language, then a
	// manual track, then English auto-generated).
	void selectTextTrack('');
}
