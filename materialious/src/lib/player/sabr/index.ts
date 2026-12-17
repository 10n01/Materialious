import type { VideoPlay } from '#lib/api/model';
import { SabrStreamingAdapter } from 'googlevideo/sabr-streaming-adapter';
import type shaka from 'shaka-player/dist/shaka-player.ui';
import { ShakaPlayerAdapter } from './ShakaPlayerAdapter';
import { Constants, YT } from 'youtubei.js';
import { get } from 'svelte/store';
import { poTokenCacheStore } from '#lib/store';
import { buildSabrFormat } from 'googlevideo/utils';
import { isUnrestrictedPlatform } from '#lib/backend';
import { refreshVideoPoToken } from '#lib/api/youtubejs/video';

export async function injectSabr(
	video: VideoPlay,
	player: shaka.Player
): Promise<SabrStreamingAdapter | null> {
	if (!video.ytjs || !isUnrestrictedPlatform()) return null;

	// Primes BotGuard attestation state, without it SABR servers may
	// silently stop sending media mid-playback until the user seeks.
	// https://github.com/LuanRT/YouTube.js/issues/1121
	try {
		await video.ytjs.innertube.getAttestationChallenge('ENGAGEMENT_TYPE_UNBOUND');
	} catch {
		// Continue regardless
	}

	const playerAdapter = new ShakaPlayerAdapter();

	// The token may come from an integrity token kept between videos. If
	// YouTube leaves it pending or rejects it, mint once more from a fresh
	// attestation; later requests then carry the new token.
	let poTokenRefreshed = false;
	playerAdapter.onStreamProtectionStatus = (status) => {
		if (status < 2 || poTokenRefreshed || !video.ytjs) return;
		poTokenRefreshed = true;
		console.warn(`[PoToken] Stream protection status ${status}, minting a fresh token`);
		refreshVideoPoToken(video.videoId).catch((error) => {
			console.warn('[PoToken] Fresh token failed:', error);
		});
	};

	const sabrAdapter = new SabrStreamingAdapter({
		playerAdapter,
		clientInfo: {
			osName: video.ytjs.innertube.session.context.client.osName,
			osVersion: video.ytjs.innertube.session.context.client.osVersion,
			clientName: parseInt(
				Constants.CLIENT_NAME_IDS[
					video.ytjs.innertube.session.context.client
						.clientName as keyof typeof Constants.CLIENT_NAME_IDS
				]
			),
			clientVersion: video.ytjs.innertube.session.context.client.clientVersion
		}
	});

	sabrAdapter.onMintPoToken(async () => {
		return get(poTokenCacheStore) || '';
	});

	// YouTube asks for a reload, e.g. while it still waits for proof (a PO token) that
	// this is a real player. The answer brings a new streaming URL *and* a new
	// streaming config: keeping the old config made every later request fail with
	// sabr.malformed_config, freezing playback about a minute in or after a seek.
	sabrAdapter.onReloadPlayerResponse(async (reloadContext) => {
		if (!video.ytjs) return;

		const poToken = get(poTokenCacheStore);
		const reloadedInfo = await video.ytjs.innertube.actions.execute('/player', {
			videoId: video.videoId,
			contentCheckOk: true,
			racyCheckOk: true,
			playbackContext: {
				contentPlaybackContext: {
					signatureTimestamp: video.ytjs.innertube.session.player?.signature_timestamp
				},
				reloadPlaybackContext: reloadContext
			},
			...(poToken ? { serviceIntegrityDimensions: { poToken } } : {})
		});

		const parsedInfo = new YT.VideoInfo(
			[reloadedInfo],
			video.ytjs.innertube.actions,
			video.ytjs.video.cpn
		);
		const streamingUrl = parsedInfo.streaming_data?.server_abr_streaming_url;
		if (!streamingUrl) {
			console.warn('[Materialious Player] SABR reload returned no streaming URL');
			return;
		}
		sabrAdapter.setStreamingURL(await video.ytjs.innertube.session.player!.decipher(streamingUrl));
		sabrAdapter.setUstreamerConfig(
			(
				parsedInfo.player_config ?? video.ytjs.video.player_config
			)?.media_common_config.media_ustreamer_request_config?.video_playback_ustreamer_config
		);
	});

	const isLive = video.ytjs.video.basic_info.is_live;
	const isPostLiveDVR =
		!!video.ytjs.video.basic_info.is_post_live_dvr ||
		(video.ytjs.video.basic_info.is_live_content &&
			!!(
				video.ytjs.video.streaming_data?.dash_manifest_url ||
				video.ytjs.video.streaming_data?.hls_manifest_url
			));

	if (video.ytjs.video.streaming_data && !isPostLiveDVR && !isLive) {
		sabrAdapter.setStreamingURL(
			await video.ytjs.innertube.session.player!.decipher(
				video.ytjs.video.streaming_data?.server_abr_streaming_url
			)
		);
		sabrAdapter.setUstreamerConfig(
			video.ytjs.video.player_config?.media_common_config.media_ustreamer_request_config
				?.video_playback_ustreamer_config
		);
		sabrAdapter.setServerAbrFormats(
			video.ytjs.video.streaming_data.adaptive_formats.map(buildSabrFormat)
		);
	}

	sabrAdapter.attach(player);

	return sabrAdapter;
}
