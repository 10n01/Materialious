import { androidPoTokenMinter } from '#lib/android/youtube/minter';
import type {
	AdaptiveFormats,
	Captions,
	Image,
	StoryBoard,
	Thumbnail,
	VideoBase,
	VideoPlay
} from '#lib/api/model';
import { playerDefaultLanguage, poTokenCacheStore } from '#lib/store';
import { convertToSeconds } from '#lib/time';
import { Capacitor } from '@capacitor/core';
import { get } from 'svelte/store';
import type { Types } from 'youtubei.js';
import { Innertube, Utils, YT, YTNodes, Platform } from 'youtubei.js';
import { getInnertube } from '.';
import { isUnrestrictedPlatform } from '#lib/backend';
import { webPoTokenMinter } from '#lib/web/youtube/minter';
import { associateAvatar } from '#lib/thumbnail';
import { isAndroidTv } from '#lib/platform';
import ISO6391 from 'iso-639-1';

Platform.shim.eval = async (data: Types.BuildScriptResult) => new Function(data.output)();

export interface VideoIntermediate {
	innertube: Innertube;
	video: YT.VideoInfo;
	clientPlaybackNonce: string;
	rawPlayerResponse: import('youtubei.js').ApiResponse;
	authorThumbnails: Image[];
	descString: string;
	recommendedVideos: VideoBase[];
	storyboard: StoryBoard[];
}

const videoIntermediateCache = new Map<string, VideoIntermediate>();

const PO_TOKEN_REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';

function mintVideoPoToken(videoId: string, forceRefresh = false): Promise<string> {
	switch (Capacitor.getPlatform()) {
		case 'electron':
			return window.electronAPI.generatePoToken(PO_TOKEN_REQUEST_KEY, videoId);
		case 'android':
			return androidPoTokenMinter(PO_TOKEN_REQUEST_KEY, videoId, forceRefresh);
		default:
			return webPoTokenMinter(PO_TOKEN_REQUEST_KEY, videoId);
	}
}

// The token only depends on the video ID, so it is minted while the video
// page is being fetched instead of after it.
const pendingPoTokens = new Map<string, Promise<string>>();

function startVideoPoTokenMint(videoId: string): void {
	pendingPoTokens.clear();
	const pending = mintVideoPoToken(videoId);
	// Errors surface when the player awaits it.
	pending.catch(() => {});
	pendingPoTokens.set(videoId, pending);
}

function takeVideoPoToken(videoId: string): Promise<string> {
	const pending = pendingPoTokens.get(videoId);
	pendingPoTokens.delete(videoId);
	return pending ?? mintVideoPoToken(videoId);
}

/**
 * Mints a new token for the playing video after YouTube stopped accepting
 * the current one. On Android this also makes the runtime attest again
 * instead of reusing its integrity token.
 */
export async function refreshVideoPoToken(videoId: string): Promise<void> {
	poTokenCacheStore.set(await mintVideoPoToken(videoId, true));
}

type AdaptiveFormat = NonNullable<YT.VideoInfo['streaming_data']>['adaptive_formats'][number];

/**
 * The TV only switches between the original audio and a Vietnamese dub
 * (TvWatch), so it drops the other dubbed audio tracks. A video with many
 * auto-dubs otherwise gave Shaka about 90 audio formats, over 1,500
 * audio/video pairs to check on the TV's slow CPU before the first request.
 */
function keepTvAudioFormats(formats: AdaptiveFormat[]): AdaptiveFormat[] {
	const baseLanguage = (language?: string | null) => (language ?? '').toLowerCase().split(/[-_.]/)[0];
	const wanted = new Set(['vi']);
	const preferred = get(playerDefaultLanguage);
	const preferredCode = preferred && preferred !== 'original' ? ISO6391.getCode(preferred) : '';
	if (preferredCode) wanted.add(preferredCode);

	const kept = formats.filter(
		(format) =>
			format.has_video ||
			!format.audio_track ||
			format.is_original ||
			format.audio_track.audio_is_default ||
			wanted.has(baseLanguage(format.language ?? format.audio_track.id))
	);
	// Never leave a video without audio.
	return kept.some((format) => format.has_audio && !format.has_video) ? kept : formats;
}

export async function getVideoPageYTjs(videoId: string): Promise<VideoPlay> {
	if (!isUnrestrictedPlatform()) {
		throw new Error('Platform not supported');
	}

	startVideoPoTokenMint(videoId);

	const innertube = await getInnertube();

	const clientPlaybackNonce = Utils.generateRandomString(16);

	const watchEndpoint = new YTNodes.NavigationEndpoint({ watchEndpoint: { videoId } });
	// The two requests are independent; fetching them together saves a round trip.
	const [rawPlayerResponse, rawNextResponse] = await Promise.all([
		watchEndpoint.call(innertube.actions, {
			contentCheckOk: true,
			racyCheckOk: true,
			playbackContext: {
				contentPlaybackContext: {
					signatureTimestamp: innertube.session.player?.signature_timestamp
				}
			}
		}),
		watchEndpoint.call(innertube.actions, {
			override_endpoint: '/next'
		})
	]);
	const video = new YT.VideoInfo(
		[rawPlayerResponse, rawNextResponse],
		innertube.actions,
		clientPlaybackNonce
	);

	if (!video.primary_info || !video.secondary_info) {
		throw new Error('Unable to pull video info from youtube.js');
	}

	const descString = video.secondary_info.description?.toString() || '';

	// The /next response already carries the channel avatar; only fetch the
	// channel page (a third sequential request) when it does not.
	let authorThumbnails: Image[] =
		(video.secondary_info.owner?.author?.thumbnails as Image[] | undefined) ?? [];
	if (video.basic_info.channel_id) {
		if (!authorThumbnails.length) {
			const channel = await innertube.getChannel(video.basic_info.channel_id);
			authorThumbnails = channel.metadata.avatar as Image[];
		}
		await associateAvatar(video.basic_info.channel_id, authorThumbnails);
	}

	const recommendedVideos: VideoBase[] = [];
	video.watch_next_feed?.forEach((recommended) => {
		if (
			!recommended.is(YTNodes.LockupView) ||
			recommended.content_type !== 'VIDEO' ||
			!recommended.metadata ||
			!recommended.content_image?.is(YTNodes.ThumbnailView) ||
			!recommended.metadata.metadata ||
			recommended.metadata.metadata.metadata_rows.length < 2
		)
			return;

		// A Short in the feed opens the Shorts player (reelWatchEndpoint).
		const onTap = recommended.renderer_context?.command_context?.on_tap;
		if (onTap?.name === 'reelWatchEndpoint' || onTap?.metadata?.url?.startsWith('/shorts/')) return;

		let lengthSeconds: number = 0;
		recommended.content_image.overlays.forEach((overlay) => {
			if (overlay.is(YTNodes.ThumbnailBottomOverlayView)) {
				overlay.badges.forEach((badge) => {
					if (
						badge.is(YTNodes.ThumbnailBadgeView) &&
						badge.badge_style === 'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT'
					) {
						lengthSeconds = convertToSeconds(badge.text);
					}
				});
			}
		});

		// Whole ("6,2 N lượt xem"): the card reads the number and its unit from it.
		const viewCountText =
			recommended.metadata.metadata.metadata_rows[1]?.metadata_parts?.[0]?.text?.text ?? '';

		recommendedVideos.push({
			videoThumbnails: (recommended?.content_image.image as Thumbnail[]) || [],
			videoId: recommended.content_id ?? '',
			title: recommended.metadata?.title?.toString() ?? '',
			viewCountText,
			author: recommended.metadata.metadata.metadata_rows[0]?.metadata_parts?.[0]?.text?.text ?? '',
			lengthSeconds,
			authorId:
				recommended.metadata?.image?.renderer_context?.command_context?.on_tap?.payload?.browseId ||
				'',
			type: 'video'
		});
	});

	const storyboard: StoryBoard[] = [];
	if (video.storyboards && 'boards' in video.storyboards) {
		video.storyboards.boards.forEach((board) => {
			storyboard.push({
				templateUrl: board.template_url,
				url: board.template_url,
				count: board.storyboard_count,
				height: board.thumbnail_height,
				width: board.thumbnail_width,
				interval: board.interval,
				storyboardCount: board.storyboard_count,
				storyboardHeight: board.thumbnail_height,
				storyboardWidth: board.thumbnail_width,
				columns: board.columns,
				rows: board.rows
			});
		});
	}

	const intermediate: VideoIntermediate = {
		innertube,
		video,
		clientPlaybackNonce,
		rawPlayerResponse,
		authorThumbnails,
		descString,
		recommendedVideos,
		storyboard
	};

	videoIntermediateCache.set(videoId, intermediate);

	return {
		type: 'video',
		title: video.primary_info?.title?.toString() || '',
		viewCount: Number(video.basic_info.view_count || 0),
		viewCountText: video.basic_info.view_count?.toString() || '0',
		likeCount: video.basic_info.like_count || 0,
		dislikeCount: 0,
		allowRatings: false,
		rating: 0,
		isListed: 0,
		isFamilyFriendly: video.basic_info.is_family_safe || true,
		genre: video.basic_info.category || '',
		genreUrl: '',
		dashUrl: undefined,
		adaptiveFormats: [],
		formatStreams: [],
		recommendedVideos: recommendedVideos,
		authorThumbnails: authorThumbnails,
		captions: [],
		authorId: video.basic_info.channel_id || '',
		authorUrl: `/channel/${video.basic_info.channel_id}`,
		authorVerified: false,
		description: descString,
		descriptionHtml: video.secondary_info.description?.toHTML() || descString,
		published: 0,
		publishedText: video.primary_info.published?.toString() || '',
		premiereTimestamp: video.basic_info.is_upcoming
			? Math.floor(video.basic_info.start_timestamp?.getTime() || 0 / 1000)
			: undefined,
		hlsUrl: video.streaming_data?.hls_manifest_url || undefined,
		liveNow: video.basic_info.is_live || false,
		premium: (video as any)?.playability_status?.error_screen?.offer_id === 'sponsors_only_video',
		storyboards: storyboard,
		isUpcoming: video?.playability_status?.status !== 'OK',
		videoId: videoId,
		videoThumbnails: video.basic_info.thumbnail as Thumbnail[],
		author: video.basic_info.author || 'Unknown',
		lengthSeconds: video.basic_info.duration || 0,
		subCountText: video.secondary_info.owner?.subscriber_count.text || '',
		keywords: video.basic_info.keywords || [],
		allowedRegions: [],
		ytjs: undefined,
		fallbackPatch: 'youtubejs'
	};
}

export async function continueVideoPlayerYTjs(videoId: string): Promise<{
	dashUrl?: string;
	adaptiveFormats: AdaptiveFormats[];
	captions: Captions[];
	hlsUrl?: string;
	ytjs: import('#lib/api/model.js').Ytjs;
}> {
	const intermediate = videoIntermediateCache.get(videoId);
	if (!intermediate) {
		const full = await getVideoYTjs(videoId);
		return {
			dashUrl: full.dashUrl,
			adaptiveFormats: full.adaptiveFormats,
			captions: full.captions,
			hlsUrl: full.hlsUrl,
			ytjs: full.ytjs!
		};
	}

	videoIntermediateCache.delete(videoId);

	const { innertube, video, clientPlaybackNonce, rawPlayerResponse } = intermediate;

	poTokenCacheStore.set(await takeVideoPoToken(videoId));

	let dashUri: string | undefined;

	// Unsupported format fix
	// https://github.com/LuanRT/googlevideo/issues/42
	if (video.streaming_data) {
		video.streaming_data.adaptive_formats = video.streaming_data.adaptive_formats.filter(
			(format) => format.xtags !== 'CgcKAnZiEgEx'
		);
		if (isAndroidTv()) {
			video.streaming_data.adaptive_formats = keepTvAudioFormats(
				video.streaming_data.adaptive_formats
			);
		}
	}

	const adaptiveFormats: AdaptiveFormats[] = [];
	video.streaming_data?.adaptive_formats.forEach((format) => {
		adaptiveFormats.push({
			index: format.index_range?.start?.toString() || '',
			bitrate: format.bitrate?.toString() || '',
			init: format.init_range?.start?.toString() || '',
			url: format.url || '',
			itag: format.itag?.toString() || '',
			type: format.mime_type,
			clen: '',
			lmt: '',
			projectionType: 0,
			resolution: format.width && format.height ? `${format.height}p` : undefined,
			size: format.width && format.height ? `${format.width}x${format.height}` : undefined
		});
	});

	const isPostLiveDVR =
		!!video.basic_info.is_post_live_dvr ||
		(video.basic_info.is_live_content &&
			!!(video.streaming_data?.dash_manifest_url || video.streaming_data?.hls_manifest_url));

	if (video.streaming_data) {
		if (video.basic_info.is_live) {
			dashUri = video.streaming_data.dash_manifest_url
				? `${video.streaming_data.dash_manifest_url}/mpd_version/7`
				: video.streaming_data.hls_manifest_url;
		} else if (isPostLiveDVR) {
			dashUri = video.streaming_data.hls_manifest_url
				? video.streaming_data.hls_manifest_url
				: `${video.streaming_data.dash_manifest_url}/mpd_version/7`;
		} else {
			const manifest = await video.toDash({
				manifest_options: {
					is_sabr: true,
					include_thumbnails: false
				}
			});
			dashUri = `data:application/dash+xml;base64,${btoa(manifest)}`;
		}
	}

	const captions: Captions[] = [];
	video.captions?.caption_tracks?.forEach((caption) => {
		const url = new URL(caption.base_url);

		url.searchParams.set('potc', '1');
		url.searchParams.set('pot', get(poTokenCacheStore) ?? '');
		url.searchParams.set('c', innertube.session.context.client.clientName);
		url.searchParams.set('fmt', 'vtt');

		url.searchParams.delete('xosf');

		captions.push({
			label: caption.name?.toString() || '',
			language_code: caption.language_code,
			url: url.toString()
		});
	});

	return {
		dashUrl: dashUri,
		adaptiveFormats,
		captions,
		hlsUrl: video.streaming_data?.hls_manifest_url || undefined,
		ytjs: {
			innertube: innertube,
			video: video,
			clientPlaybackNonce: clientPlaybackNonce,
			rawApiResponse: rawPlayerResponse
		}
	};
}

export async function getVideoYTjs(videoId: string): Promise<VideoPlay> {
	const pageVideo = await getVideoPageYTjs(videoId);
	const playerData = await continueVideoPlayerYTjs(videoId);

	return {
		...pageVideo,
		dashUrl: playerData.dashUrl,
		adaptiveFormats: playerData.adaptiveFormats,
		captions: playerData.captions,
		hlsUrl: playerData.hlsUrl,
		ytjs: playerData.ytjs
	};
}
