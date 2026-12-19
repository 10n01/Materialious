<script lang="ts">
	import { page } from '$app/state';
	import { getBestThumbnail } from '#lib/images';
	import { videoLength } from '#lib/numbers';
	import { generateChapterWebVTT, type ParsedDescription } from '#lib/description';
	import { Capacitor, SystemBars, SystemBarsStyle, SystemBarType } from '@capacitor/core';
	import { error } from '@sveltejs/kit';
	import Mousetrap from 'mousetrap';
	import { CapacitorMusicControls } from 'capacitor-music-controls-plugin';
	import shaka from 'shaka-player/dist/shaka-player.ui';
	import { KeepAwake } from '@capgo/capacitor-keep-awake';
	import { SponsorBlock, type Category, type Segment } from 'sponsorblock-api';
	import { onDestroy, onMount } from 'svelte';
	import { _ } from '#lib/i18n/index';
	import { get } from 'svelte/store';
	import { Slider } from 'melt/builders';
	import type { VideoPlay } from '#lib/api/model';
	import type { Snippet } from 'svelte';
	import {
		playerAlwaysLoopStore,
		playerAndroidLockOrientation,
		playerAndroidPauseOnNetworkChange,
		playerAutoPlayStore,
		playerDefaultLanguage,
		playerDefaultPlaybackSpeed,
		playerPreferredVolumeStore,
		playerProxyVideosStore,
		playerSavePlaybackPositionStore,
		playerState,
		playerIsInWindowFullscreen,
		playerYouTubeJsFallback,
		sponsorBlockCategoriesStore,
		sponsorBlockDisplayToastStore,
		sponsorBlockStore,
		sponsorBlockUrlStore,
		keybindStore,
		invidiousInstanceStore
	} from '#lib/store';
	import { setStatusBarColor } from '#lib/theme/index';
	import { getVideoYTjs } from '#lib/api/youtubejs/video';
	import {
		goToNextVideo,
		goToPreviousVideo,
		restoreDefaultLanguage,
		publishAudioState,
		setCurrentPlayer,
		clearCurrentPlayer,
		restoreQualityPreference,
		toggleSubtitles
	} from '#lib/player/index';
	import { isHistoryVideo } from '#lib/player/historyQueue';
	import { manifestDomainInclusion } from '#lib/player/manifest';
	import { injectSabr } from '#lib/player/sabr/index';
	import type { SabrStreamingAdapter } from 'googlevideo/sabr-streaming-adapter';
	import { fade } from 'svelte/transition';
	import { addToast } from '#lib/components/Toast.svelte';
	import { getPublicEnv } from '#lib/env';
	import { isAndroidTv, isMobile } from '#lib/utils';
	import { isUnrestrictedPlatform, isYTBackend } from '#lib/backend';
	import { isOwnBackend } from '#lib/shared/index';
	import Settings, { setActiveAudioTrack, setActiveVideoTrack } from './settings/Settings.svelte';
	import CaptionSettings from './settings/CaptionSettings.svelte';
	import Airplay from './settings/Airplay.svelte';
	import Pip from './settings/Pip.svelte';
	import FullscreenToggle from './settings/FullscreenToggle.svelte';
	import Timeline from './Timeline.svelte';
	import TouchControls from './TouchControls.svelte';
	import { Network, type ConnectionStatus } from '@capacitor/network';
	import { ScreenOrientation, type ScreenOrientationResult } from '@capacitor/screen-orientation';
	import ClosedCaptions from './ClosedCaptions.svelte';
	import {
		getVideoWatchHistory,
		historyExcludedVideoIds,
		pendingHistorySeconds,
		saveWatchHistory,
		updateWatchHistory
	} from '#lib/api/index';

	interface Props {
		data: { video: VideoPlay; content: ParsedDescription; playlistId: string | null };
		currentTime?: number;
		userManualSeeking?: boolean;
		isEmbed?: boolean;
		playerElement?: HTMLMediaElement | undefined;
		showControls?: boolean;
		playerIsPip?: boolean;
		/** TV: buttons shown left of the clock, above the timeline. */
		tvActions?: Snippet;
	}

	let {
		data,
		isEmbed = false,
		playerIsPip = false,
		playerElement = $bindable(undefined),
		currentTime = $bindable(0),
		userManualSeeking = $bindable(false),
		showControls = false,
		tvActions
	}: Props = $props();

	let segments: Segment[] = $state([]);
	let segmentManualSkip: Segment | undefined = $state();
	let watchProgressInterval: ReturnType<typeof setInterval>;
	let keepAwakeSupported = $state(false);
	// The media notification, created without holding up playback (see onMount).
	let musicControlsReady: Promise<unknown> | undefined;
	// Settles when the video first plays, or loading it ends; default subtitles wait for it.
	let resolveCaptionsReady: () => void = () => {};
	const captionsReady = new Promise<void>((resolve) => (resolveCaptionsReady = resolve));

	async function requestKeepAwake() {
		if (!keepAwakeSupported) return;
		try {
			await KeepAwake.keepAwake();
		} catch {
			// Continue regardless
		}
	}

	async function releaseKeepAwake() {
		if (!keepAwakeSupported) return;
		try {
			await KeepAwake.allowSleep();
		} catch {
			// Continue regardless
		}
	}

	let showVideoRetry = $state(false);

	let player: shaka.Player;
	let sabrAdapter: SabrStreamingAdapter | null;

	let androidInitialNetworkStatus: ConnectionStatus | undefined;
	let androidOriginalOrigination: ScreenOrientationResult | undefined;

	let playerContainer: HTMLElement;
	let playerCurrentPlaybackState = $state(false);
	let playerMaxKnownTime = $state(data.video.lengthSeconds);
	let playerIsBuffering = $state(false);
	let playerVolume = $state($playerPreferredVolumeStore);
	let playerVideoEndTimePretty: string = $state('');

	// TV: the corner chip is a wall clock (the end time meant little there). Updated
	// on a timer because timeupdate stops while paused.
	$effect(() => {
		if (!isAndroidTv()) return;
		const updateClock = () => {
			playerVideoEndTimePretty = new Date().toLocaleTimeString([], {
				hour: '2-digit',
				minute: '2-digit',
				hour12: true
			});
		};
		updateClock();
		const clockTimer = setInterval(updateClock, 10000);
		return () => clearInterval(clockTimer);
	});
	let playerIsFullscreen = $state(false);
	let playerInitalInteract = $state(true);

	const playerVolumeSlider = new Slider({
		onValueChange: (volumeToSet) => {
			if (!playerElement) return;
			showPlayerUI();
			playerElement.volume = volumeToSet;
		},
		value: () => playerVolume,
		max: 1,
		min: 0,
		step: 0.01
	});

	function saveVolumePreference() {
		if (!playerElement) return;
		playerVolume = playerElement.volume;
		playerPreferredVolumeStore.set(playerElement.volume);
	}

	function restoreVolumePreference() {
		if (!playerElement) return;
		playerElement.volume = $playerPreferredVolumeStore;
		playerVolume = playerElement.volume;
	}

	function skipSegment(segment: Segment) {
		if (!playerElement) return;

		segmentManualSkip = undefined;

		if (Math.round(playerElement.currentTime) >= Math.round(playerElement.duration)) {
			return;
		}
		playerElement.currentTime = segment.endTime + 1;
		if (!get(sponsorBlockDisplayToastStore)) {
			addToast({
				data: {
					text: `${$_('skipping')} ${segment.category}`
				}
			});
		}
	}

	async function setupSponsorSkip() {
		if (!$sponsorBlockUrlStore || !$sponsorBlockCategoriesStore || !$sponsorBlockStore) return;
		const sponsorBlock = new SponsorBlock('', { baseURL: $sponsorBlockUrlStore });

		const sponsorBlockCategoryKeys = Object.keys($sponsorBlockCategoriesStore);

		if (sponsorBlockCategoryKeys.length === 0) return;

		try {
			segments = await sponsorBlock.getSegments(
				data.video.videoId,
				sponsorBlockCategoryKeys as Category[]
			);
		} catch (error) {
			console.error('Sponsorskip errored with:', error);
		}

		if (segments.length === 0) return;

		playerElement?.addEventListener('timeupdate', () => {
			segments.forEach((segment) => {
				if (!playerElement) return;

				if (
					playerElement.currentTime >= segment.startTime &&
					playerElement.currentTime <= segment.endTime
				) {
					const segmentTrigger = $sponsorBlockCategoriesStore[segment.category];

					if (segmentTrigger === 'automatic') {
						skipSegment(segment);
					} else if (segmentTrigger === 'manual') {
						if (!segmentManualSkip) {
							addToast({
								data: {
									text: `${$_('upcomingSegment')} ${segment.category}`,
									action: {
										action: () => skipSegment(segment),
										text: $_('skip')
									}
								}
							});
						}
						segmentManualSkip = segment;
					}
				}
			});
		});
	}

	function loadTimeFromUrl(): boolean {
		if (player) {
			const timeGivenUrl = page.url.searchParams.get('time');
			if (timeGivenUrl && !isNaN(parseFloat(timeGivenUrl))) {
				if (!playerElement) return false;
				playerElement.currentTime = Number(timeGivenUrl);
				return true;
			}
		}

		return false;
	}

	$effect(() => {
		loadTimeFromUrl();
	});

	function toggleFullscreen() {
		if (document.fullscreenElement) {
			document.exitFullscreen();
			playerIsFullscreen = false;
		} else {
			playerContainer.requestFullscreen();
			playerIsFullscreen = true;
		}
	}

	function toggleInWindowFullscreen() {
		playerIsInWindowFullscreen.update((v) => !v);
	}

	async function loadVideo() {
		showVideoRetry = false;

		sabrAdapter = await injectSabr(data.video, player);

		if (data.video.fallbackPatch === 'youtubejs' && !isYTBackend()) {
			addToast({ data: { text: $_('player.youtubeJsFallBack') } });
		}

		setupSponsorSkip();

		player.addEventListener('loaded', () => {
			console.log('[Materialious Player] shaka loaded event fired');
			restoreQualityPreference(player);
			restoreDefaultLanguage(player);

			setActiveAudioTrack(player);
			setActiveVideoTrack(player);
			publishAudioLanguage();
		});
		// Audio language changes when the user picks another (e.g. auto-dubbed) track.
		player.addEventListener('variantchanged', publishAudioLanguage);

		if (!data.video.liveNow) {
			if (watchProgressInterval) {
				clearInterval(watchProgressInterval);
			}
			// Auto save watch progress every minute.
			watchProgressInterval = setInterval(() => savePlayerbackHistory(), 60000);

			let dashUrl: string;

			// Due to CORs issues with redirects, hosted instances of Materialious
			// dirctly provide the companion instance
			// while clients can just use the reirect provided by Invidious' API
			// A YouTube.js fallback carries its own SABR manifest; never swap in the companion's.
			if (getPublicEnv('DEFAULT_COMPANION_INSTANCE') && !data.video.fallbackPatch) {
				dashUrl = `${getPublicEnv('DEFAULT_COMPANION_INSTANCE')}/api/manifest/dash/id/${data.video.videoId}`;
			} else {
				if (!data.video.dashUrl) {
					error(500, 'No dash manifest found');
				}
				dashUrl = data.video.dashUrl;
			}

			if (dashUrl && dashUrl.startsWith('/')) {
				const instance = get(invidiousInstanceStore);
				if (instance) {
					dashUrl = new URL(dashUrl, instance).href;
				}
			}

			if (!data.video.fallbackPatch && (!isUnrestrictedPlatform() || $playerProxyVideosStore)) {
				dashUrl += '?local=true';
			}

			if (
				(Capacitor.getPlatform() === 'android' ||
					(isOwnBackend() && Capacitor.getPlatform() === 'web')) &&
				$playerProxyVideosStore &&
				!data.video.fallbackPatch
			) {
				console.log('[Materialious Player] Fetching DASH manifest via manifestDomainInclusion...', dashUrl);
				const manifest = await manifestDomainInclusion(dashUrl);
				console.log('[Materialious Player] Loading manifest in Shaka player...');
				await player.load(manifest, await getPlaybackHistory());
				console.log('[Materialious Player] player.load manifest completed!');
			} else {
				console.log('[Materialious Player] Loading direct dashUrl...', dashUrl);
				await player.load(dashUrl, await getPlaybackHistory());
				console.log('[Materialious Player] player.load dashUrl completed!');
			}

			if (data.content.timestamps) {
				try {
					player.addChaptersTrack(
						`data:text/vtt;base64,${btoa(generateChapterWebVTT(data.content.timestamps, playerMaxKnownTime))}`,
						get(playerDefaultLanguage)
					);
				} catch {
					// Continue regardless
				}
			}
		} else {
			if (data.video.fallbackPatch === 'youtubejs') {
				if (!data.video.dashUrl) {
					error(500, 'No dash manifest found');
					return;
				}
				await player.load(data.video.dashUrl);
			} else {
				await player.load(data.video.hlsUrl + '?local=true');
			}
		}

		if ($playerDefaultPlaybackSpeed && playerElement) {
			playerElement.playbackRate = $playerDefaultPlaybackSpeed;
		}

		await autoPlayAfterLoad();
	}

	// Single place that starts autoplay, called once player.load() has resolved.
	// Previously play() was triggered both from Shaka's 'loaded' event and right
	// after load(), which raced and could reject with AbortError.
	async function autoPlayAfterLoad() {
		if (!$playerAutoPlayStore || !playerElement || !playerElement.paused) return;

		try {
			await playerElement.play();
		} catch (err) {
			console.error('[Materialious Player] autoplay rejected:', err);
		}
	}

	async function reloadVideo() {
		showVideoRetry = false;
		data.video = await getVideoYTjs(data.video.videoId);
		await loadVideo();
	}

	function toggleVideoPlaybackStatus() {
		if (playerCurrentPlaybackState) {
			playerElement?.pause();
		} else {
			playerElement?.play();
		}
	}

	let showPlayerUiTimeout: ReturnType<typeof setTimeout>;
	function showPlayerUI() {
		// TV: the TV page drives showControls; focusing its buttons scrolls the
		// container, and this timer would then hide the controls under them.
		if (isAndroidTv()) return;
		showControls = true;

		if (showPlayerUiTimeout) clearTimeout(showPlayerUiTimeout);

		showPlayerUiTimeout = setTimeout(() => {
			showControls = false;
			playerInitalInteract = true;
		}, 5000);
	}

	async function onAndroidFullscreenChange() {
		const videoFormats = data.video.adaptiveFormats.filter((format) =>
			format.type.startsWith('video/')
		);

		const isFullScreen = !!document.fullscreenElement;

		if (isFullScreen) {
			// Ensure bar color is black while in fullscreen
			await SystemBars.setStyle({ style: SystemBarsStyle.Light });
			await SystemBars.hide({
				bar: SystemBarType.NavigationBar
			});
			await SystemBars.hide({
				bar: SystemBarType.StatusBar
			});
		} else {
			await setStatusBarColor();
		}

		if (!$playerAndroidLockOrientation) return;

		if (isFullScreen && videoFormats[0]?.size) {
			const widthHeight = videoFormats[0].size.split('x');

			if (widthHeight.length !== 2) return;

			if (Number(widthHeight[0]) > Number(widthHeight[1])) {
				await ScreenOrientation.lock({ orientation: 'landscape' });
			} else {
				await ScreenOrientation.lock({ orientation: 'portrait' });
			}
		} else {
			await ScreenOrientation.lock({
				orientation: (androidOriginalOrigination as ScreenOrientationResult).type
			});
		}
	}

	async function androidHandleRotate() {
		if (
			Capacitor.getPlatform() !== 'android' ||
			data.video.adaptiveFormats.length === 0 ||
			isAndroidTv()
		)
			return;

		androidOriginalOrigination = await ScreenOrientation.orientation();

		document.addEventListener('fullscreenchange', onAndroidFullscreenChange);
	}

	onMount(async () => {
		shaka.polyfill.installAll();
		if (!shaka.Player.isBrowserSupported()) {
			addToast({
				data: {
					text: 'Browser not supported for playback.'
				}
			});
			return;
		}

		player = new shaka.Player();
		setCurrentPlayer(player);

		player.configure({
			preferredAudioCodecs: ['opus'],
			abr: {
				enabled: true,
				// The TV's WebView reports most decoded frames as dropped (about 34 of 40
				// while playing smoothly), so Shaka kept banning each quality for 30 s and
				// fell back to 240p–480p after a video was opened.
				...(isAndroidTv() ? { droppedFrames: false } : {})
			},
			streaming: {
				failureCallback: (error: shaka.util.Error) => {
					console.error('Streaming failure:', error);
					player.retryStreaming(5);
				},
				// The TV plays from a LAN companion: buffer more to ride out slow moments.
				bufferingGoal: isAndroidTv() ? 60 : 30,
				rebufferingGoal: isAndroidTv() ? 5 : 2,
				bufferBehind: isAndroidTv() ? 30 : 15,
				// Jump over small gaps in the buffer instead of stalling
				// until the user manually seeks.
				gapDetectionThreshold: 1,
				// After a seek (e.g. resuming a History video) the TV's decoder needs over a
				// second to decode from the previous keyframe. With Shaka's default 1 s stall
				// threshold it nudged the playhead every second, flushing the decoder each
				// time, and playback took about 5 s to start.
				...(isAndroidTv() ? { stallThreshold: 3 } : {}),
				retryParameters: {
					maxAttempts: 4,
					fuzzFactor: 0.5,
					timeout: 15 * 1000
				}
			}
		});

		if (playerElement) playerElement.loop = $playerAlwaysLoopStore;

		if ($playerState) {
			playerState.set({ ...$playerState, playerElement: playerElement });
		}

		// Change instantly to stop video from being loud for a second
		restoreVolumePreference();

		if (playerElement) await player.attach(playerElement);

		player?.addEventListener('error', (event) => {
			const error = (event as CustomEvent).detail as shaka.util.Error;
			console.error('[SHAKA PLAYER ERROR]', error.code, error.severity, error.category, error.message, error.data);
		});

		player?.addEventListener('buffering', (event) => {
			console.log('[Materialious Player] Buffering state:', (event as CustomEvent).buffering);
		});

		window.addEventListener('unhandledrejection', onUnhandledRejection);

		playerElement?.addEventListener('volumechange', saveVolumePreference);

		// Not awaited: on the TV this takes about 0.7 s and playback does not need it.
		KeepAwake.isSupported()
			.then(({ isSupported }) => {
				keepAwakeSupported = isSupported;
				if (isSupported && playerElement && !playerElement.paused) requestKeepAwake();
			})
			.catch(() => {
				// Continue without keeping the screen awake.
			});

		document.addEventListener('visibilitychange', async () => {
			if (document.visibilityState === 'visible' && !playerElement?.paused) {
				await requestKeepAwake();
			}
		});

		if (Capacitor.getPlatform() === 'android') {
			await androidHandleRotate();

			androidInitialNetworkStatus = await Network.getStatus();

			Network.addListener('networkStatusChange', (networkStatus) => {
				if (
					androidInitialNetworkStatus?.connectionType !== networkStatus.connectionType &&
					$playerAndroidPauseOnNetworkChange
				) {
					playerElement?.pause();
					addToast({ data: { text: $_('player.pauseOnNetworkChange'), icon: 'wifi_off' } });
				}
			});

			// Not awaited: creating the notification took about 7 s on the TV, and loading
			// the video waited for it.
			musicControlsReady = CapacitorMusicControls.create({
				track: data.video.title,
				artist: data.video.author,
				cover: getBestThumbnail(data.video.videoThumbnails, 800, 800),
				hasPrev: data.playlistId !== null,
				hasNext: data.playlistId !== null,
				isPlaying: true,
				hasClose: true,
				dismissable: true,
				playIcon: '',
				pauseIcon: '',
				prevIcon: '',
				nextIcon: '',
				closeIcon: '',
				notificationIcon: '',
				ticker: `Now playing "${data.video.title}"`
			}).catch((error) => {
				console.warn('[Materialious Player] Media notification failed:', error);
			});

			// @ts-expect-error: Is handle correctly via https://github.com/ingageco/capacitor-music-controls-plugin
			document.addEventListener('controlsNotification', (event: { message: string }) => {
				if (
					event.message === 'music-controls-headset-unplugged' ||
					event.message === 'music-controls-pause'
				) {
					playerElement?.pause();
					return;
				} else if (event.message === 'music-controls-play') {
					playerElement?.play();
					return;
				}

				if (data.playlistId) {
					if (event.message === 'music-controls-next') {
						goToNextVideo(data.video, data.playlistId);
					} else if (event.message === 'music-controls-previous') {
						goToPreviousVideo(data.playlistId);
					}
				}
			});

			playerElement?.addEventListener('play', () => {
				musicControlsReady?.then(() => CapacitorMusicControls.updateIsPlaying({ isPlaying: true }));
			});

			playerElement?.addEventListener('pause', () => {
				musicControlsReady?.then(() =>
					CapacitorMusicControls.updateIsPlaying({ isPlaying: false })
				);
			});
		} else if ('mediaSession' in navigator) {
			const metadataArtwork: MediaImage[] = [];
			data.video.videoThumbnails.forEach((thumbnail) => {
				metadataArtwork.push({
					type: 'image/jpeg',
					sizes: `${thumbnail.width}x${thumbnail.height}`,
					src: thumbnail.url
				});
			});

			navigator.mediaSession.metadata = new MediaMetadata({
				title: data.video.title,
				artist: data.video.author,
				artwork: metadataArtwork
			});

			navigator.mediaSession.setActionHandler('play', () => playerElement?.play());

			navigator.mediaSession.setActionHandler('pause', () => playerElement?.pause());

			navigator.mediaSession.setActionHandler('seekbackward', (details) => {
				if (!playerElement) return;

				playerElement.currentTime = Math.max(
					playerElement.currentTime - (details.seekOffset || 10),
					0
				);
			});

			navigator.mediaSession.setActionHandler('seekforward', (details) => {
				if (!playerElement) return;

				playerElement.currentTime = Math.min(
					playerElement.currentTime + (details.seekOffset || 10),
					playerElement.duration
				);
			});

			navigator.mediaSession.setActionHandler('seekto', (details) => {
				if (!playerElement) return;

				if (details.fastSeek && 'fastSeek' in playerElement) {
					playerElement.fastSeek(details.seekTime ?? 0);
				} else {
					playerElement.currentTime = details.seekTime ?? 0;
				}
			});

			navigator.mediaSession.setActionHandler('stop', () => {
				if (!playerElement) return;
				playerElement.pause();
				playerElement.currentTime = 0;
			});

			if (data.playlistId) {
				navigator.mediaSession.setActionHandler('previoustrack', () => {
					goToPreviousVideo(data.playlistId);
				});

				navigator.mediaSession.setActionHandler('nexttrack', async () => {
					await goToNextVideo(data.video, data.playlistId);
				});
			}
		}

		Mousetrap.bind($keybindStore.togglePlay, () => {
			if (!playerElement) return;

			if (playerElement.paused) {
				playerElement.play();
			} else {
				playerElement.pause();
			}

			showPlayerUI();

			return false;
		});

		if (!isAndroidTv()) {
			Mousetrap.bind($keybindStore.skipSponsor, () => {
				if (segmentManualSkip) {
					skipSegment(segmentManualSkip);
					showPlayerUI();
				}
			});
		}
		Mousetrap.bind($keybindStore.toggleSubtitles, () => {
			toggleSubtitles();
			showPlayerUI();
			return false;
		});

		Mousetrap.bind($keybindStore.toggleFullscreen, () => {
			toggleFullscreen();
			showPlayerUI();
			return false;
		});

		Mousetrap.bind($keybindStore.speedDown, () => {
			if (!playerElement) return;
			playerElement.playbackRate = playerElement.playbackRate - 0.25;
			showPlayerUI();
			return false;
		});

		Mousetrap.bind($keybindStore.speedUp, () => {
			if (!playerElement) return;
			playerElement.playbackRate = playerElement.playbackRate + 0.25;
			showPlayerUI();
			return false;
		});

		Mousetrap.bind($keybindStore.frameBack, () => {
			if (!playerElement) return;

			const currentTrack = player.getVariantTracks().find((track) => track.active);
			const frameTime = 1 / (currentTrack?.frameRate || 30);
			playerElement.currentTime -= frameTime;

			showPlayerUI();
		});

		Mousetrap.bind($keybindStore.frameForward, () => {
			if (!playerElement) return;

			const currentTrack = player.getVariantTracks().find((track) => track.active);
			const frameTime = 1 / (currentTrack?.frameRate || 30);
			playerElement.currentTime += frameTime;

			showPlayerUI();
		});

		playerElement?.addEventListener('pause', async () => {
			playerCurrentPlaybackState = false;
			playerIsBuffering = false;
			savePlayerbackHistory();
			await releaseKeepAwake();
			showPlayerUI();
		});

		playerElement?.addEventListener('ended', async () => {
			playerCurrentPlaybackState = false;
			playerIsBuffering = false;
			await releaseKeepAwake();
			// History videos: the TV page shows its end screen instead.
			if (isHistoryVideo(data.video.videoId)) return;
			await goToNextVideo(data.video, data.playlistId);
		});

		playerElement?.addEventListener('playing', async () => {
			playerCurrentPlaybackState = true;
			playerIsBuffering = false;
			await requestKeepAwake();
		});

		playerElement?.addEventListener('waiting', () => {
			playerCurrentPlaybackState = false;
			playerIsBuffering = true;
			showPlayerUI();
		});

		playerElement?.addEventListener('timeupdate', () => {
			if (!playerElement) return;

			countPlayedTime(playerElement.currentTime);

			if (!userManualSeeking) {
				currentTime = playerElement.currentTime ?? 0;
			}

			if (playerMaxKnownTime === 0 || currentTime > playerMaxKnownTime) {
				playerMaxKnownTime = Number(playerElement.currentTime);
			}

			// TV shows the current time instead (see the clock effect below).
			if (isAndroidTv()) return;

			const remainingTime = playerMaxKnownTime - playerElement.currentTime;
			const videoEnds = new Date(Date.now() + remainingTime * 1000);

			playerVideoEndTimePretty = videoEnds.toLocaleTimeString([], {
				hour: '2-digit',
				minute: '2-digit',
				hour12: true
			});
		});

		playerElement?.addEventListener('playing', () => resolveCaptionsReady(), { once: true });

		try {
			await loadVideo();
			// Not playing after loading (autoplay off): subtitles need not wait any longer.
			if (playerElement?.paused) resolveCaptionsReady();
		} catch (error: unknown) {
			resolveCaptionsReady();
			console.error('[Materialious Player] loadVideo failed:', error);

			// Fallback to progressive formatStream if available
			if (data.video.formatStreams && data.video.formatStreams.length > 0) {
				console.log('[Materialious Player] Falling back to progressive formatStream[0] MP4...');
				try {
					let streamUrl = data.video.formatStreams[0].url;
					if (streamUrl.startsWith('/')) {
						const instance = get(invidiousInstanceStore);
						if (instance) {
							streamUrl = new URL(streamUrl, instance).href;
						}
					}
					await player.load(streamUrl, await getPlaybackHistory());
					await autoPlayAfterLoad();
					console.log('[Materialious Player] formatStream fallback succeeded!');
					return;
				} catch (fallbackError) {
					console.error('[Materialious Player] formatStream fallback also failed:', fallbackError);
				}
			}

			if (
				!isUnrestrictedPlatform() ||
				data.video.fallbackPatch === 'youtubejs' ||
				(error as shaka.extern.Error).code !== 1001
			)
				return;

			showVideoRetry = true;
			if ($playerYouTubeJsFallback) {
				await reloadVideo();
			}
		}
	});

	async function getPlaybackHistory(): Promise<number> {
		if (loadTimeFromUrl() || !$playerSavePlaybackPositionStore) return 0;

		let toSetTime = 0;

		const watchHistory = await getVideoWatchHistory(data.video.videoId);
		if (watchHistory && watchHistory.progress < playerMaxKnownTime - 10) {
			toSetTime = watchHistory.progress;
		}

		return toSetTime;
	}

	// Seconds of this video actually played (seeks don't count), for videos that go
	// to history only after some playback (see pendingHistorySeconds).
	let playedSeconds = 0;
	let lastPlayedTime: number | undefined;

	function countPlayedTime(time: number) {
		const step = lastPlayedTime === undefined ? 0 : time - lastPlayedTime;
		lastPlayedTime = time;
		if (step > 0 && step < 2) playedSeconds += step;

		const videoId = data.video.videoId;
		const needed = pendingHistorySeconds.get(videoId);
		if (needed === undefined || playedSeconds < needed) return;
		pendingHistorySeconds.delete(videoId);
		historyExcludedVideoIds.delete(videoId);
		saveWatchHistory(data.video, time).then(() => savePlayerbackHistory());
	}

	function savePlayerbackHistory() {
		if (data.video.liveNow || !$playerSavePlaybackPositionStore || !playerElement) return;

		updateWatchHistory(data.video.videoId, playerElement.currentTime);
	}

	function onUnhandledRejection(e: PromiseRejectionEvent) {
		console.error('[UNHANDLED PROMISE REJECTION]', e.reason);
	}

	function publishAudioLanguage() {
		if (player) publishAudioState(player);
	}

	onDestroy(async () => {
		clearCurrentPlayer(player);
		window.removeEventListener('unhandledrejection', onUnhandledRejection);
		await releaseKeepAwake();

		if (Capacitor.getPlatform() === 'android') {
			await setStatusBarColor();
			// A notification still being created would otherwise outlive the player.
			await musicControlsReady;
			await CapacitorMusicControls.destroy();

			document.removeEventListener('fullscreenchange', onAndroidFullscreenChange);

			if (androidOriginalOrigination) {
				await ScreenOrientation.lock({
					orientation: androidOriginalOrigination.type
				});
			}
		}

		try {
			savePlayerbackHistory();
		} catch {
			// Continue regardless of error
		}

		Mousetrap.unbind([
			$keybindStore.togglePlay,
			$keybindStore.toggleSubtitles,
			$keybindStore.toggleFullscreen,
			$keybindStore.speedDown,
			$keybindStore.speedUp,
			$keybindStore.frameBack,
			$keybindStore.frameForward
		]);

		if (!isAndroidTv()) {
			Mousetrap.unbind($keybindStore.skipSponsor);
		}

		if (watchProgressInterval) clearInterval(watchProgressInterval);
		if (sabrAdapter) sabrAdapter.dispose();
		if (showPlayerUiTimeout) clearTimeout(showPlayerUiTimeout);

		if (player) {
			player.unload();
			player.destroy();
		}
	});
</script>

<div
	id="player-container"
	class:contain-video={!isAndroidTv()}
	class:full-window={$playerIsInWindowFullscreen}
	class:tv-contain-video={isAndroidTv()}
	class:hide={showVideoRetry}
	class:hide-cursor={!showControls}
	role="presentation"
	onmouseenter={showPlayerUI}
	onmousemove={showPlayerUI}
	onscroll={showPlayerUI}
	onmouseleave={() => {
		showControls = false;
		playerInitalInteract = true;
	}}
	bind:this={playerContainer}
>
	<ClosedCaptions video={data.video} bind:currentTime bind:showControls ready={captionsReady} />

	<video
		controls={false}
		bind:this={playerElement}
		poster={getBestThumbnail(data.video.videoThumbnails, 9999, 9999)}
	></video>
	{#if isEmbed && !isAndroidTv()}
		<div
			class="chip surface-container-highest"
			style="position: absolute;top: 10px;left: 10px;font-size: 18px;"
		>
			{data.video.title}
		</div>
	{/if}

	{#if showControls}
		<div id="mobile-time" transition:fade>
			<p class="chip surface-container-highest s">
				{#if data.video.liveNow}
					{$_('thumbnail.live')}
				{:else}
					{videoLength(currentTime)} / {videoLength(playerMaxKnownTime)}
				{/if}
			</p>
			{#if playerVideoEndTimePretty && playerVideoEndTimePretty !== ''}
				<p class="chip surface-container-highest">
					{playerVideoEndTimePretty}
				</p>
			{/if}
		</div>
	{/if}
	<TouchControls
		{playerElement}
		{showPlayerUI}
		{toggleVideoPlaybackStatus}
		{toggleFullscreen}
		bind:playerInitalInteract
		bind:playerMaxKnownTime
		bind:playerIsBuffering
	/>
	<div id="player-controls" class="hide" class:show={showControls}>
		<Timeline
			{playerElement}
			{currentTime}
			{showPlayerUI}
			{segments}
			{playerIsPip}
			video={data.video}
			content={data.content}
			bind:userManualSeeking
			bind:playerMaxKnownTime
		/>
		<nav>
			{#if !isAndroidTv()}
				<nav class="no-wrap">
					<button class="surface-container-highest" onclick={toggleVideoPlaybackStatus}>
						<i>
							{#if playerCurrentPlaybackState}
								pause
							{:else}
								play_arrow
							{/if}
						</i>
					</button>
					{#if !isMobile() && !playerIsPip}
						<div class="player-slider volume m l" {...playerVolumeSlider.root}>
							<div class="track">
								<div class="range"></div>
								<div {...playerVolumeSlider.thumb}></div>
							</div>
						</div>
					{/if}
				</nav>
			{:else if tvActions}
				{@render tvActions()}
			{/if}

			<div class="max"></div>

			<nav class="no-wrap">
				<p class="chip m l" style="height: 100%;">
					{#if data.video.liveNow}
						{$_('thumbnail.live')}
					{:else}
						{videoLength(currentTime)} / {videoLength(data.video.lengthSeconds)}
					{/if}
				</p>
				{#if !isAndroidTv() && !playerIsPip}
					<CaptionSettings video={data.video} />
					{#if playerElement}
						<Settings {player} {playerElement} />
						<Airplay {playerElement} />
						<Pip {playerElement} />
					{/if}
					{#if Capacitor.getPlatform() !== 'android'}
						<button
							class="surface-container-highest"
							class:primary={$playerIsInWindowFullscreen}
							onclick={toggleInWindowFullscreen}
						>
							<i>fit_screen</i>
						</button>
					{/if}
					<FullscreenToggle {toggleFullscreen} {playerIsFullscreen} />
				{/if}
			</nav>
		</nav>
	</div>
</div>

{#if data.video.premium}
	<article class="video-placeholder">
		<p>{$_('premium')}</p>
	</article>
	<div class="space"></div>
{:else if showVideoRetry}
	<article class="video-placeholder">
		{#if $playerYouTubeJsFallback}
			<p>{$_('player.youtubeJsLoading')}</p>
			<progress class="circle large"></progress>
		{:else}
			<p>{$_('player.retryText')}</p>
			<button onclick={reloadVideo}>{$_('player.enableYoutubejsTemp')}</button>
			<div class="space"></div>
			<button
				class="border"
				onclick={async () => {
					playerYouTubeJsFallback.set(true);
					await reloadVideo();
				}}>{$_('player.enableYoutubejsPerm')}</button
			>
		{/if}
	</article>
	<div class="space"></div>
{/if}

<style>
	#player-container {
		position: relative;
		width: 100%;
	}

	.full-window {
		max-height: none !important;
		max-width: none !important;
		height: 100dvh;
	}

	#player-controls {
		position: absolute;
		bottom: 0;
		left: 0;
		right: 0;
		padding: 10px;
	}

	#mobile-time {
		position: absolute;
		top: 0;
		right: 0;
		padding: 10px;
	}

	#mobile-time .chip {
		border: none;
		margin: 0;
	}

	.contain-video {
		max-height: 80vh;
		max-width: calc(80vh * 16 / 9);
		overflow: hidden;
		position: relative;
		flex: 1;
		background-color: black;
		aspect-ratio: 16 / 9;
	}

	.tv-contain-video {
		height: 100vh;
		width: calc(100vh * 16 / 9);
		max-width: 100vw;
		max-height: 100vh;
		overflow: hidden;
		position: relative;
		flex: 1;
		background-color: black;
		aspect-ratio: 16 / 9;
	}

	video[poster] {
		height: 100%;
		width: 100%;
	}

	video {
		position: absolute;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		max-height: 100%;
		max-width: 100%;
		object-fit: contain;
		background-color: black;
	}

	.chip {
		background-color: var(--surface-container-highest);
		color: var(--on-surface);
		border: none;
	}

	.hide-cursor {
		cursor: none;
	}
</style>
