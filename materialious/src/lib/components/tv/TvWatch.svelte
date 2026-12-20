<script lang="ts" module>
	// Videos watched before the current one in this TV session. Module level: the page
	// remounts on every video change (the layout awaits each navigation).
	let previousVideoStack: string[] = [];
	let goingBackToPrevious = false;
</script>

<script lang="ts">
	import Player from '#lib/components/player/Player.svelte';
	import { letterCase } from '#lib/letterCasing';
	import Mousetrap from 'mousetrap';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { _ } from '#lib/i18n/index';
	import {
		playlistCacheStore,
		activeCaptionTrack,
		playerAudioLanguage,
		playerAudioOptions
	} from '#lib/store';
	import { isShortRecommendation, selectAudio, toggleSubtitles } from '#lib/player/index';
	import { fade } from 'svelte/transition';
	import { beforeNavigate, goto } from '$app/navigation';
	import { resolveWatchPath } from '#lib/paths';
	import { delayHistoryFor } from '#lib/watch';
	import { imageHandleCors, getBestLandscapeThumbnail } from '#lib/images';
	import { compactNumber, videoLength } from '#lib/numbers';
	import { relativeTimestamp } from '#lib/time';
	import { getNextFocus } from '@bbc/tv-lrud-spatial';
	import { keyCodeMap } from '#lib/utils';
	import { pushBackHandler } from '#lib/backButton';
	import {
		baseLanguage,
		findCaptionInLanguage,
		pickTranscriptCaption
	} from '#lib/player/captions';
	import {
		findActiveIndex,
		loadTranscript,
		withoutSoundTags,
		type TranscriptSentence
	} from '#lib/player/transcript';
	import { translateTranscript } from '#lib/player/translate';
	import TvTranscriptPanel from '#lib/components/tv/TvTranscriptPanel.svelte';
	import TvUpNextPanel from '#lib/components/tv/TvUpNextPanel.svelte';
	import TvChaptersPanel from '#lib/components/tv/TvChaptersPanel.svelte';
	import { clearHistoryVideo, isHistoryVideo } from '#lib/player/historyQueue';
	import type { WatchDetails } from '#lib/watch';

	let { data }: { data: WatchDetails } = $props();

	let playerElement: HTMLMediaElement | undefined = $state();
	let showInfo = $state(false);
	let infoPanel: HTMLElement | undefined = $state();
	// Opened from the Description button, the drawer shows only the video's description.
	let infoDescriptionOnly = $state(false);
	let descriptionBox: HTMLElement | undefined = $state();
	let playerCurrentTime: number = $state(0);
	let showControls = $state(false);
	let currentTime = $state(0);
	let userManualSeeking = $state(false);
	let currentSpeed = $state(1.0);

	let autoHideTimer: ReturnType<typeof setTimeout> | null = null;
	let seekRaf: number | null = null;
	let seekStartTime = 0;
	let isSeeking = false;
	let lastUpdate = 0;

	const hasPlaylist = $derived(!!data.playlistId && data.playlistId in $playlistCacheStore);
	const recommendedList = $derived(
		(data.video.recommendedVideos ?? []).filter((video) => !isShortRecommendation(video))
	);
	const hasRecommended = $derived(recommendedList.length > 0);
	// Speed menu, fastest on top.
	const speeds = [2.0, 1.5, 1.25, 1.0, 0.9];

	// Publish date like the video thumbnails: relative/short date from `published` (seconds,
	// or an ISO string in recommendations), else Invidious' `publishedText`.
	function publishedLabel(video: object): string {
		const { published, publishedText } = video as {
			published?: number | string;
			publishedText?: string;
		};
		if (published) {
			const time = typeof published === 'string' ? Date.parse(published) : published * 1000;
			if (Number.isFinite(time) && time > 0) return relativeTimestamp(time, false);
		}
		return publishedText ?? '';
	}

	// Offer a switch between the original audio and a Vietnamese dub, only when the video
	// has a Vietnamese auto-dub (and is not originally Vietnamese).
	const originalAudio = $derived($playerAudioOptions.find((option) => option.original));
	const hasVietnameseDub = $derived(
		!!originalAudio &&
			baseLanguage(originalAudio.language) !== 'vi' &&
			$playerAudioOptions.some((option) => baseLanguage(option.language) === 'vi')
	);
	const listeningVietnamese = $derived(baseLanguage($playerAudioLanguage ?? '') === 'vi');

	function handleToggleAudio() {
		selectAudio(listeningVietnamese ? 'original' : 'vi');
		resetAutoHideTimer();
	}

	// The Transcript button in the full-screen button bar switches to the 3-panel layout
	// (video, up next, transcript); the video keeps playing. Back leaves the video.
	let mode: 'fullscreen' | 'panels' = $state('fullscreen');
	let videoFocusButton: HTMLButtonElement | undefined = $state();
	let videoActions: HTMLElement | undefined = $state();
	let videoPlayButton: HTMLButtonElement | undefined = $state();
	// The buttons and time over the small video hide after a while without a key press.
	const VIDEO_CONTROLS_HIDE_MS = 6000;
	let videoControlsVisible = $state(true);
	let videoControlsTimer: ReturnType<typeof setTimeout> | undefined;
	// The video or one of its buttons has focus: show the small buttons over the video.
	let videoAreaFocus: 'video' | 'action' | null = $state(null);
	let videoPaused = $state(false);
	let transcriptPanel: ReturnType<typeof TvTranscriptPanel> | undefined = $state();
	let upNextPanel: ReturnType<typeof TvUpNextPanel> | undefined = $state();
	let chaptersPanel: ReturnType<typeof TvChaptersPanel> | undefined = $state();
	// The right panel lists up next, or the video's chapters (Chapters in the gear menu).
	let rightPanel: 'upnext' | 'chapters' = $state('upnext');
	// Gear button on the small video: a menu with the speed and Chapters buttons.
	let settingsOpen = $state(false);
	let settingsButton: HTMLButtonElement | undefined = $state();
	let settingsMenu: HTMLElement | undefined = $state();
	let transcriptSentences: TranscriptSentence[] = $state([]);
	let transcriptStatus: 'idle' | 'loading' | 'ready' | 'empty' | 'error' = $state('idle');
	// Video and caption track the transcript was loaded for.
	let transcriptKey: string | null = null;
	// Base language code of the transcript shown ("en", "vi", ...).
	let transcriptLanguage: string | null = $state(null);
	// Language picked with OK in the transcript; null follows the audio (see pickTranscriptCaption).
	let transcriptLanguageChoice: 'en' | 'vi' | null = $state(null);
	let transcriptFocused = $state(false);
	let transcriptError = $state('');
	// OK in the transcript switches between English and Vietnamese. Without Vietnamese
	// captions, the English transcript is machine translated.
	const canSwitchTranscriptLanguage = $derived(
		!!findCaptionInLanguage(data.video.captions ?? [], 'en')
	);
	// OK switches mode on keydown; its keyup must not reach the play/pause binding.
	let swallowEnterKeyUp = false;

	const upNextVideos = $derived(
		hasPlaylist ? $playlistCacheStore[data.playlistId!].videos : recommendedList
	);
	const upNextTitle = $derived(hasPlaylist ? $_('playlistVideos') : $_('recommendedVideos'));

	// In fullscreen a button bar (previous video, CC, speed) sits above the timeline:
	// always while paused, and while playing after Up until it is left.
	let pausedBar: HTMLElement | undefined = $state();
	let ccButton: HTMLButtonElement | undefined = $state();
	let speedButton: HTMLButtonElement | undefined = $state();
	let speedMenuOpen = $state(false);
	let barWhilePlaying = $state(false);
	let barIdleTimer: ReturnType<typeof setTimeout> | null = null;
	const BAR_IDLE_MS = 8000;
	const showPausedBar = $derived(
		mode === 'fullscreen' && !showInfo && (videoPaused || barWhilePlaying)
	);
	// A key handled by the bar: its keyup must not reach the Mousetrap bindings.
	let swallowKeyUp: string | null = null;

	// Snapshot for the "previous video" button; the page remounts per video.
	const previousVideoIds = previousVideoStack.slice();

	// End screen for videos opened from History: count down to the first recommended
	// video, or replay this one.
	const END_COUNTDOWN_S = 5;
	let endScreen = $state(false);
	let endCountdown = $state(END_COUNTDOWN_S);
	let endNext: { videoId: string; title: string; author: string } | undefined = $state(undefined);
	let endTimer: ReturnType<typeof setInterval> | null = null;
	let endScreenEl: HTMLElement | undefined = $state();

	function stopEndCountdown() {
		if (endTimer) clearInterval(endTimer);
		endTimer = null;
	}

	function endButtons(): HTMLButtonElement[] {
		return Array.from(endScreenEl?.querySelectorAll<HTMLButtonElement>('button') ?? []);
	}

	function openEndScreen() {
		if (!isHistoryVideo(data.video.videoId)) return;
		endNext = recommendedList[0];
		endCountdown = END_COUNTDOWN_S;
		speedMenuOpen = false;
		if (showInfo) closeInfo();
		endScreen = true;
		stopEndCountdown();
		if (endNext) {
			endTimer = setInterval(() => {
				endCountdown -= 1;
				if (endCountdown <= 0) playEndNext();
			}, 1000);
		}
		// Play now is focused when there is a next video, otherwise Replay.
		tick().then(() => endButtons().at(-1)?.focus());
	}

	function closeEndScreen() {
		stopEndCountdown();
		endScreen = false;
		(document.activeElement as HTMLElement | null)?.blur();
	}

	function playEndNext() {
		const next = endNext;
		closeEndScreen();
		if (next) goto(resolveWatchPath(next.videoId), { replace: true });
	}

	function replayEnded() {
		closeEndScreen();
		showControls = false;
		if (!playerElement) return;
		playerElement.currentTime = 0;
		playerElement.play();
	}

	beforeNavigate(({ to }) => {
		const nextVideoId = to?.route.id?.endsWith('/tv/[slug]') ? to.params?.slug : undefined;
		if (!nextVideoId) {
			// Leaving the player ends the session.
			previousVideoStack = [];
			goingBackToPrevious = false;
			clearHistoryVideo();
			return;
		}
		if (nextVideoId === data.video.videoId) return;
		// The next video (e.g. recommended) is not from History.
		clearHistoryVideo();
		// Recommended videos (and the one played next) go to the watch history after
		// 30 s of playback; playlist videos as usual.
		if (!to?.url.searchParams.get('playlist')) delayHistoryFor(nextVideoId, 30);
		if (goingBackToPrevious) {
			goingBackToPrevious = false;
			return;
		}
		previousVideoStack.push(data.video.videoId);
	});

	$effect(() => {
		if (showPausedBar) {
			untrack(() => {
				if (playerElement) currentSpeed = playerElement.playbackRate || 1.0;
			});
			return;
		}
		untrack(() => {
			speedMenuOpen = false;
			barWhilePlaying = false;
			if (pausedBar?.contains(document.activeElement)) {
				(document.activeElement as HTMLElement).blur();
			}
		});
	});

	function formatSpeed(speed: number): string {
		return `${speed}x`;
	}

	function barButtons(): HTMLButtonElement[] {
		return Array.from(pausedBar?.querySelectorAll<HTMLButtonElement>('.tv-bar-btn') ?? []);
	}

	function barHasFocus(): boolean {
		return !!pausedBar && pausedBar.contains(document.activeElement);
	}

	function focusPausedBar() {
		barButtons()[0]?.focus();
	}

	/** Up in fullscreen: paused, the first button on the left; playing, CC. */
	function enterBarFromUp() {
		if (videoPaused) {
			focusPausedBar();
			return;
		}
		barWhilePlaying = true;
		showControls = true;
		restartBarIdleTimer();
		tick().then(() => (ccButton ?? barButtons()[0])?.focus());
	}

	// While playing, the bar goes away after a while without a key.
	function restartBarIdleTimer() {
		if (barIdleTimer) clearTimeout(barIdleTimer);
		barIdleTimer = null;
		if (!barWhilePlaying) return;
		barIdleTimer = setTimeout(() => {
			if (barWhilePlaying && !videoPaused) leavePausedBar();
		}, BAR_IDLE_MS);
	}

	function leavePausedBar() {
		speedMenuOpen = false;
		(document.activeElement as HTMLElement | null)?.blur();
		if (barWhilePlaying) {
			barWhilePlaying = false;
			if (barIdleTimer) clearTimeout(barIdleTimer);
			barIdleTimer = null;
			if (!videoPaused) showControls = false;
		}
	}

	function playPreviousVideo() {
		const videoId = previousVideoStack.pop();
		if (!videoId) return;
		goingBackToPrevious = true;
		goto(resolveWatchPath(videoId), { replace: true });
	}

	function openSpeedMenu() {
		if (playerElement) currentSpeed = playerElement.playbackRate || 1.0;
		speedMenuOpen = true;
		tick().then(() => {
			const options = Array.from(
				pausedBar?.querySelectorAll<HTMLButtonElement>('.tv-speed-option') ?? []
			);
			(options.find((option) => option.classList.contains('selected')) ?? options[0])?.focus();
		});
	}

	function closeSpeedMenu() {
		speedMenuOpen = false;
		tick().then(() => speedButton?.focus());
	}

	function chooseSpeed(speed: number) {
		setSpeed(speed);
		closeSpeedMenu();
	}

	function handlePausedBarKeyDown(event: KeyboardEvent) {
		const key = event.key;
		if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'].includes(key)) return;
		event.stopPropagation();
		swallowKeyUp = key;
		restartBarIdleTimer();
		if (key === 'Enter') return; // The focused button handles it as a click.
		event.preventDefault();

		if (speedMenuOpen) {
			const options = Array.from(
				pausedBar?.querySelectorAll<HTMLButtonElement>('.tv-speed-option') ?? []
			);
			const index = options.indexOf(document.activeElement as HTMLButtonElement);
			if (key === 'ArrowUp') options[Math.max(index - 1, 0)]?.focus();
			else if (key === 'ArrowDown') options[Math.min(index + 1, options.length - 1)]?.focus();
			else closeSpeedMenu();
			return;
		}

		const buttons = barButtons();
		const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
		if (key === 'ArrowLeft') buttons[Math.max(index - 1, 0)]?.focus();
		else if (key === 'ArrowRight') buttons[Math.min(index + 1, buttons.length - 1)]?.focus();
		else if (key === 'ArrowDown') leavePausedBar();
	}

	// The transcript follows the language being heard (original or an auto-dub).
	async function ensureTranscript(
		video: typeof data.video,
		audioLanguage: string | null,
		originalLanguage: string | null,
		choice: 'en' | 'vi' | null
	) {
		const captions = video.captions ?? [];
		let caption = choice ? findCaptionInLanguage(captions, choice) : undefined;
		// Vietnamese asked for but not available: translate the English transcript.
		const translate = choice === 'vi' && !caption;
		if (translate) caption = findCaptionInLanguage(captions, 'en');
		caption ??= pickTranscriptCaption(captions, audioLanguage, originalLanguage);
		const key = `${video.videoId}:${caption?.label ?? ''}${translate ? ':vi' : ''}`;
		if (transcriptKey === key) return;
		transcriptKey = key;
		transcriptSentences = [];
		transcriptError = '';
		transcriptLanguage = translate ? 'vi' : caption ? baseLanguage(caption.language_code) : null;

		if (!caption) {
			transcriptStatus = 'empty';
			return;
		}

		transcriptStatus = 'loading';
		try {
			let sentences = await loadTranscript(video.videoId, caption, video.fallbackPatch);
			if (transcriptKey !== key) return;
			if (translate && sentences.length > 0) {
				const shown = () => {
					if (transcriptKey !== key || transcriptStatus === 'ready') return;
					transcriptStatus = 'ready';
					if (transcriptFocused) tick().then(() => transcriptPanel?.focus());
				};
				try {
					sentences = await translateTranscript(
						`${video.videoId}:${caption.label}`,
						sentences,
						baseLanguage(caption.language_code),
						'vi',
						findActiveIndex(sentences, playerCurrentTime),
						(partial) => {
							if (transcriptKey !== key) return;
							transcriptSentences = withoutSoundTags(partial);
							shown();
						}
					);
				} catch (error) {
					console.error('Transcript translation failed', error);
					if (transcriptKey !== key) return;
					transcriptSentences = [];
					transcriptError = $_('tv.translateFailed');
					transcriptStatus = 'error';
					return;
				}
				if (transcriptKey !== key) return;
				transcriptSentences = withoutSoundTags(sentences);
				shown();
				return;
			}
			// The Vietnamese transcript leaves out "[âm nhạc]", "[ca hát]"...
			transcriptSentences = transcriptLanguage === 'vi' ? withoutSoundTags(sentences) : sentences;
			transcriptStatus = transcriptSentences.length > 0 ? 'ready' : 'empty';
			// Keep the focus in the transcript across a language switch.
			if (transcriptFocused) tick().then(() => transcriptPanel?.focus());
		} catch (error) {
			console.error('Transcript failed to load', error);
			if (transcriptKey !== key) return;
			transcriptStatus = 'error';
		}
	}

	// Loaded on first use of the panels, and again if the audio language changes.
	$effect(() => {
		if (mode === 'panels') {
			ensureTranscript(
				data.video,
				$playerAudioLanguage,
				originalAudio?.language ?? null,
				transcriptLanguageChoice
			);
		}
	});

	function enterPanels() {
		if (showInfo) closeInfo();
		if (isSeeking) stopSeeking();
		showControls = false;
		// A video with chapters opens on them; otherwise on up next.
		rightPanel = data.content.timestamps?.length ? 'chapters' : 'upnext';
		mode = 'panels';
		tick().then(focusVideoArea);
	}

	function enterFullscreen() {
		swallowEnterKeyUp = true;
		mode = 'fullscreen';
		(document.activeElement as HTMLElement | null)?.blur();
	}

	function handleBack(): boolean {
		if (endScreen) {
			closeEndScreen();
			return true;
		}
		if (speedMenuOpen) {
			closeSpeedMenu();
			return true;
		}
		if (settingsOpen) {
			closeSettings();
			return true;
		}
		if (barHasFocus()) {
			leavePausedBar();
			return true;
		}
		if (showInfo) {
			closeInfo();
			return true;
		}
		return false;
	}

	function switchTranscriptLanguage() {
		if (!canSwitchTranscriptLanguage) return;
		transcriptPanel?.holdFocus();
		transcriptLanguageChoice = transcriptLanguage === 'vi' ? 'en' : 'vi';
	}

	function playUpNext(videoId: string) {
		swallowEnterKeyUp = true;
		if (videoId === data.video.videoId) {
			mode = 'fullscreen';
			(document.activeElement as HTMLElement | null)?.blur();
			return;
		}
		goto(resolveWatchPath(videoId, hasPlaylist ? data.playlistId! : undefined), {
			replace: true
		});
	}

	// The small video is entered on its play/pause button.
	function focusVideoArea() {
		(videoPlayButton ?? videoFocusButton)?.focus();
	}

	// From the chapters, the small video is entered on its rightmost button (full screen).
	function focusVideoRightmost() {
		(videoFocusButton ?? videoPlayButton)?.focus();
	}

	function pokeVideoControls() {
		videoControlsVisible = true;
		clearTimeout(videoControlsTimer);
		videoControlsTimer = setTimeout(() => (videoControlsVisible = false), VIDEO_CONTROLS_HIDE_MS);
	}

	// Shown while the video area has focus, until it has been left alone for a while.
	$effect(() => {
		if (videoAreaFocus === null) {
			videoControlsVisible = true;
			return;
		}
		pokeVideoControls();
		return () => clearTimeout(videoControlsTimer);
	});

	// Any key shows the hidden controls again; OK and Left/Right only do that, so a key
	// pressed without seeing the buttons does not act on one. OK also goes back to play/pause.
	function wakeVideoControls(event: KeyboardEvent): boolean {
		const wasHidden = !videoControlsVisible;
		pokeVideoControls();
		if (!wasHidden || !['Enter', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return false;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Enter') videoPlayButton?.focus();
		return true;
	}

	// Slow-down button on the small video: 1.0 <-> 0.9 (any other speed goes back to 1.0).
	function toggleSlowSpeed() {
		setSpeed(Math.abs(currentSpeed - 1) < 0.01 ? 0.9 : 1.0);
	}

	function settingsMenuItems(): HTMLButtonElement[] {
		return [...(settingsMenu?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
	}

	function toggleSettings() {
		if (settingsOpen) {
			closeSettings();
			return;
		}
		settingsOpen = true;
		// The menu opens above the gear, so the focus starts on its bottom item.
		tick().then(() => settingsMenuItems().at(-1)?.focus());
	}

	/** Closes the gear menu; the focus goes back to the gear if it was in the menu. */
	function closeSettings() {
		const focusInMenu = !!settingsMenu?.contains(document.activeElement);
		settingsOpen = false;
		if (focusInMenu) settingsButton?.focus();
	}

	// The menu goes with the buttons when they hide, and when the focus leaves it.
	$effect(() => {
		if (!videoControlsVisible && settingsOpen) closeSettings();
	});

	function handleSettingsFocusOut(event: FocusEvent) {
		const next = event.relatedTarget as Node | null;
		if (!next || !(event.currentTarget as HTMLElement).contains(next)) settingsOpen = false;
	}

	function toggleChapters() {
		rightPanel = rightPanel === 'chapters' ? 'upnext' : 'chapters';
		closeSettings();
	}

	// Up/Down move in the menu (Down past the last item goes back to the gear);
	// Left/Right close it.
	function handleSettingsMenuKeyDown(event: KeyboardEvent) {
		if (wakeVideoControls(event)) return;
		if (!event.key.startsWith('Arrow')) return;
		event.preventDefault();
		event.stopPropagation();
		const items = settingsMenuItems();
		const index = items.indexOf(event.currentTarget as HTMLButtonElement);
		if (event.key === 'ArrowUp') items[index - 1]?.focus();
		else if (event.key === 'ArrowDown' && items[index + 1]) items[index + 1].focus();
		else closeSettings();
	}

	// Back to up next, keeping the focus in the right panel.
	function closeChapters() {
		rightPanel = 'upnext';
		tick().then(() => {
			if (!upNextPanel?.focus()) focusVideoArea();
		});
	}

	function seekToChapter(time: number) {
		if (playerElement) playerElement.currentTime = time;
	}

	function focusRightPanel(): boolean {
		return (rightPanel === 'chapters' ? chaptersPanel : upNextPanel)?.focus() ?? false;
	}

	function handleVideoFocusKeyDown(event: KeyboardEvent) {
		if (wakeVideoControls(event)) return;
		if (!event.key.startsWith('Arrow')) return;
		event.preventDefault();
		if (event.key === 'ArrowDown') transcriptPanel?.focus();
		else if (event.key === 'ArrowRight') focusRightPanel();
		else if (event.key === 'ArrowLeft') videoActionButtons().at(-1)?.focus();
	}

	// Buttons at the bottom right of the video (−10s, play/pause, +10s, gear, CC), then
	// the full screen one, which is the video itself. Left/Right move along the row.
	function videoActionButtons(): HTMLButtonElement[] {
		return [...(videoActions?.querySelectorAll<HTMLButtonElement>('button.tv-video-action') ?? [])];
	}

	function handleVideoActionKeyDown(event: KeyboardEvent) {
		if (wakeVideoControls(event)) return;
		if (!event.key.startsWith('Arrow')) return;
		event.preventDefault();
		const buttons = videoActionButtons();
		const index = buttons.indexOf(event.currentTarget as HTMLButtonElement);
		if (event.key === 'ArrowLeft') buttons[index - 1]?.focus();
		else if (event.key === 'ArrowRight') (buttons[index + 1] ?? videoFocusButton)?.focus();
		else if (event.key === 'ArrowDown') transcriptPanel?.focus();
		else if (event.key === 'ArrowUp' && settingsOpen) settingsMenuItems().at(-1)?.focus();
	}

	function seekBy(seconds: number) {
		const element = playerElement;
		if (!element) return;
		const end = Number.isFinite(element.duration) ? element.duration : Infinity;
		element.currentTime = Math.min(Math.max(element.currentTime + seconds, 0), end);
	}

	// 75 -> "1:15", 3675 -> "1:01:15".
	function formatClock(seconds: number): string {
		const total = Math.max(0, Math.floor(seconds || 0));
		const hours = Math.floor(total / 3600);
		const minutes = Math.floor((total % 3600) / 60);
		const secs = String(total % 60).padStart(2, '0');
		return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
	}

	function togglePlay() {
		if (!playerElement) return;
		if (playerElement.paused) playerElement.play();
		else playerElement.pause();
	}

	function handleTranscriptExit(direction: 'up' | 'left' | 'right') {
		if (direction === 'right' && focusRightPanel()) return;
		focusVideoArea();
	}

	// Keys handled by the panels must not drive the full-screen bindings; if focus was
	// lost, put it back on the video.
	function inPanels(): boolean {
		if (mode !== 'panels') return false;
		if (!document.activeElement?.closest('.tv-panels')) focusVideoArea();
		return true;
	}

	// A new video (from up next or a playlist) starts full screen, transcript following the audio.
	$effect(() => {
		void data.video.videoId;
		mode = 'fullscreen';
		transcriptLanguageChoice = null;
	});

	$effect(() => {
		const element = playerElement;
		if (!element) return;
		const onTimeUpdate = () => {
			playerCurrentTime = element.currentTime;
		};
		const onPlayState = () => {
			videoPaused = element.paused;
		};
		onPlayState();
		element.addEventListener('timeupdate', onTimeUpdate);
		element.addEventListener('play', onPlayState);
		element.addEventListener('pause', onPlayState);
		element.addEventListener('ended', openEndScreen);
		return () => {
			element.removeEventListener('ended', openEndScreen);
			element.removeEventListener('timeupdate', onTimeUpdate);
			element.removeEventListener('play', onPlayState);
			element.removeEventListener('pause', onPlayState);
		};
	});

	function resetAutoHideTimer() {
		if (autoHideTimer) clearTimeout(autoHideTimer);
		if (showInfo) {
			autoHideTimer = setTimeout(() => {
				closeInfo();
			}, 7000);
		}
	}

	function openInfo(descriptionOnly = false) {
		infoDescriptionOnly = descriptionOnly;
		showInfo = true;
		resetAutoHideTimer();
		if (playerElement) currentSpeed = playerElement.playbackRate || 1.0;

		tick().then(() => {
			const focusTarget =
				descriptionBox ??
				infoPanel?.querySelector<HTMLElement>('.rec-card') ??
				infoPanel?.querySelector<HTMLElement>('.tv-chip');
			if (focusTarget) {
				focusTarget.focus();
				focusTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
		});
	}

	function openDescription() {
		leavePausedBar();
		openInfo(true);
	}

	function closeInfo() {
		if (autoHideTimer) clearTimeout(autoHideTimer);
		showInfo = false;
		infoDescriptionOnly = false;
		(document.activeElement as HTMLElement | null)?.blur();
	}

	function setSpeed(speed: number) {
		if (playerElement) {
			playerElement.playbackRate = speed;
			currentSpeed = speed;
		}
		resetAutoHideTimer();
	}

	function goToRecommended(videoId: string) {
		closeInfo();
		goto(resolveWatchPath(videoId), { replace: true });
	}

	function startSeeking(direction: 'left' | 'right') {
		if (inPanels()) return true;
		showControls = true;

		if (!playerElement || showInfo || isSeeking) return true;

		userManualSeeking = true;
		isSeeking = true;
		lastUpdate = performance.now();

		const duration = data.video.lengthSeconds;
		const base = duration * 0.005;

		function step(now: number) {
			if (!isSeeking) return;

			const elapsedTotal = (now - seekStartTime) / 1000;
			const throttleDelta = now - lastUpdate;

			if (throttleDelta > 100) {
				const factor = 1 + Math.min(elapsedTotal ** 1.2, 3);
				const amount = base * factor;

				if (direction === 'right') {
					currentTime = Math.min(currentTime + amount, duration);
				} else {
					currentTime = Math.max(currentTime - amount, 0);
				}

				lastUpdate = now;
			}

			seekRaf = requestAnimationFrame(step);
		}

		seekStartTime = performance.now();
		seekRaf = requestAnimationFrame(step);

		return false;
	}

	function stopSeeking() {
		if (mode === 'panels' && !isSeeking) return true;
		isSeeking = false;
		// Paused: the timeline and its button bar stay up after a seek.
		showControls = !!playerElement?.paused;
		userManualSeeking = false;

		if (seekRaf !== null) {
			cancelAnimationFrame(seekRaf);
			seekRaf = null;
		}

		if (playerElement && !showInfo) {
			playerElement.currentTime = currentTime;
		}
	}

	function handleInfoKeyDown(event: KeyboardEvent) {
		resetAutoHideTimer();

		if (event.key === 'Escape') {
			event.preventDefault();
			closeInfo();
			return;
		}

		// Up/Down scroll the description; Up at its top closes the drawer.
		if (
			descriptionBox &&
			document.activeElement === descriptionBox &&
			(event.key === 'ArrowUp' || event.key === 'ArrowDown')
		) {
			event.preventDefault();
			if (event.key === 'ArrowUp' && descriptionBox.scrollTop <= 0) {
				closeInfo();
				return;
			}
			const step = descriptionBox.clientHeight * 0.6;
			descriptionBox.scrollBy({ top: event.key === 'ArrowUp' ? -step : step, behavior: 'smooth' });
			return;
		}

		const keyCode = keyCodeMap[event.key];
		if (!keyCode || !infoPanel) return;

		if (
			event.key === 'ArrowUp' ||
			event.key === 'ArrowDown' ||
			event.key === 'ArrowLeft' ||
			event.key === 'ArrowRight'
		) {
			const activeEl = document.activeElement as Element | null;
			if (activeEl) {
				const nextFocus = getNextFocus(activeEl, keyCode, infoPanel);
				if (nextFocus) {
					event.preventDefault();
					(nextFocus as HTMLElement).focus();
					(nextFocus as HTMLElement).scrollIntoView({
						block: 'nearest',
						inline: 'center',
						behavior: 'smooth'
					});
					return;
				}
			}

			if (event.key === 'ArrowUp') {
				event.preventDefault();
				closeInfo();
				return;
			}
		}
	}

	// Set when the page closes. Its key bindings were left behind (unbind() missed
	// keyup ones), and Down on History or Trending opened this page's hidden info
	// drawer, whose auto-close 7 s later blurred the focused card.
	let destroyed = false;

	/** Mousetrap binding that lets the key through once this page has closed. */
	function bindKey(key: string, handler: () => boolean | void, action: string) {
		Mousetrap.bind(key, () => (destroyed ? true : handler()), action);
	}

	onMount(() => {
		if (playerElement) currentSpeed = playerElement.playbackRate || 1.0;

		const removeBackHandler = pushBackHandler(handleBack);

		// Runs before Mousetrap (document, bubbling) so a bar key's keyup is dropped.
		const onKeyUpCapture = (event: KeyboardEvent) => {
			if (swallowKeyUp && event.key === swallowKeyUp) {
				swallowKeyUp = null;
				event.stopPropagation();
			}
		};
		window.addEventListener('keyup', onKeyUpCapture, true);

		// Up in fullscreen goes to the button bar. Handled on keydown so WebView's own
		// D-pad navigation doesn't pick a bar button first.
		const onKeyDownCapture = (event: KeyboardEvent) => {
			// End screen: Up/Down move between its buttons, OK presses one. Back (keyup)
			// still reaches handleBack, which closes it.
			if (endScreen && event.key !== 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				swallowKeyUp = event.key;
				if (event.repeat) return;
				const buttons = endButtons();
				const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
				if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
					const step = event.key === 'ArrowUp' ? -1 : 1;
					buttons[Math.min(Math.max(index + step, 0), buttons.length - 1)]?.focus();
				} else if (event.key === 'Enter') {
					(buttons[index] ?? buttons.at(-1))?.click();
				}
				return;
			}
			if (event.key !== 'ArrowUp' || event.repeat) return;
			if (mode !== 'fullscreen' || showInfo || isSeeking || barHasFocus()) return;
			event.preventDefault();
			event.stopPropagation();
			swallowKeyUp = 'ArrowUp';
			enterBarFromUp();
		};
		window.addEventListener('keydown', onKeyDownCapture, true);

		bindKey(
			'down',
			() => {
				if (inPanels() || showInfo) return true;
				openInfo();
				return false;
			},
			'keyup'
		);

		bindKey(
			'up',
			() => {
				if (inPanels()) return true;
				// Paused: Up belongs to the button bar. WebView's own D-pad navigation may
				// already have focused a bar button on keydown.
				if (showPausedBar) {
					if (!barHasFocus()) focusPausedBar();
					return false;
				}
				if (!showInfo) {
					openInfo();
					return false;
				}
				return true;
			},
			'keyup'
		);

		bindKey('right', () => startSeeking('right'), 'keydown');
		bindKey('right', stopSeeking, 'keyup');
		bindKey('left', () => startSeeking('left'), 'keydown');
		bindKey('left', stopSeeking, 'keyup');

		bindKey(
			'esc',
			() => (handleBack() ? false : true),
			'keyup'
		);

		bindKey(
			'enter',
			() => {
				if (swallowEnterKeyUp) {
					swallowEnterKeyUp = false;
					return false;
				}
				if (inPanels()) return true;
				if (!showInfo) {
					if (playerElement?.paused) {
						showControls = false;
						playerElement?.play();
					} else {
						showControls = true;
						playerElement?.pause();
					}
					return false;
				}
				return true;
			},
			'keyup'
		);

		return () => {
			window.removeEventListener('keyup', onKeyUpCapture, true);
			window.removeEventListener('keydown', onKeyDownCapture, true);
			removeBackHandler();
		};
	});

	onDestroy(() => {
		destroyed = true;
		if (autoHideTimer) clearTimeout(autoHideTimer);
		if (barIdleTimer) clearTimeout(barIdleTimer);
		stopEndCountdown();
		Mousetrap.unbind(['up', 'down', 'left', 'right', 'enter', 'esc']);
		// unbind() only removes bindings of the default action: remove the keyup and
		// keydown ones made above too.
		Mousetrap.unbind(['up', 'down', 'left', 'right', 'enter', 'esc'], 'keyup');
		Mousetrap.unbind(['left', 'right'], 'keydown');
	});
</script>

{#snippet pausedBarSnippet()}
	{#if showPausedBar}
		<div
			class="tv-bar"
			role="toolbar"
			tabindex="-1"
			bind:this={pausedBar}
			onkeydown={handlePausedBarKeyDown}
		>
			{#if previousVideoIds.length > 0}
				<button
					type="button"
					class="tv-bar-btn icon-only"
					onclick={playPreviousVideo}
					aria-label={$_('tv.previousVideo')}
				>
					<i>skip_previous</i>
				</button>
			{/if}
			<button
				type="button"
				class="tv-bar-btn icon-only"
				class:active={$activeCaptionTrack !== null}
				bind:this={ccButton}
				onclick={() => toggleSubtitles()}
				aria-label={$_('tv.toggleCaptions')}
			>
				<i>{$activeCaptionTrack !== null ? 'closed_caption' : 'closed_caption_disabled'}</i>
			</button>
			<button
				type="button"
				class="tv-bar-btn icon-only"
				onclick={enterPanels}
				aria-label={$_('transcript')}
			>
				<i>article</i>
			</button>
			<button
				type="button"
				class="tv-bar-btn icon-only"
				onclick={openDescription}
				aria-label={$_('tv.description')}
			>
				<i>info</i>
			</button>
			<div class="tv-speed-wrap">
				{#if speedMenuOpen}
					<div class="tv-speed-menu" role="menu" aria-label={$_('tv.speed')}>
						<div class="tv-speed-menu-title"><i>speed</i>{$_('tv.speed')}</div>
						{#each speeds as speed (speed)}
							{@const selected = Math.abs(currentSpeed - speed) < 0.01}
							<button
								type="button"
								class="tv-speed-option"
								class:selected
								role="menuitemradio"
								aria-checked={selected}
								onclick={() => chooseSpeed(speed)}
							>
								<i>{selected ? 'check' : ''}</i>
								<span>{formatSpeed(speed)}</span>
							</button>
						{/each}
					</div>
				{/if}
				<button
					type="button"
					class="tv-bar-btn"
					class:active={Math.abs(currentSpeed - 1) >= 0.01}
					bind:this={speedButton}
					onclick={openSpeedMenu}
					aria-haspopup="menu"
					aria-expanded={speedMenuOpen}
					aria-label={$_('tv.speed')}
				>
					<i>speed</i>
					<span>{formatSpeed(currentSpeed)}</span>
				</button>
			</div>
		</div>
	{/if}
{/snippet}

<div class="tv-stage" class:panels={mode === 'panels'}>
	{#key data.video.videoId}
		<Player
			bind:playerElement
			bind:currentTime
			bind:userManualSeeking
			isEmbed={true}
			{data}
			showControls={mode === 'fullscreen' && showControls}
			tvActions={pausedBarSnippet}
		/>
	{/key}
</div>

{#if mode === 'panels'}
	<div class="tv-panels" transition:fade={{ duration: 150 }}>
		<button
			type="button"
			class="tv-video-focus"
			bind:this={videoFocusButton}
			onclick={enterFullscreen}
			onkeydown={handleVideoFocusKeyDown}
			onfocus={() => (videoAreaFocus = 'video')}
			onblur={() => (videoAreaFocus = null)}
			aria-label={$_('layout.binds.toggleFullscreen')}
		></button>
		<div class="tv-video-time" class:shown={videoAreaFocus !== null && videoControlsVisible}>
			{formatClock(playerCurrentTime)}{#if data.video.lengthSeconds > 0}
				<span>/ {formatClock(data.video.lengthSeconds)}</span>{/if}
		</div>
		<div
			class="tv-video-actions"
			class:shown={videoAreaFocus !== null && videoControlsVisible}
			bind:this={videoActions}
		>
			<button
				type="button"
				class="tv-video-action"
				onclick={() => seekBy(-10)}
				onkeydown={handleVideoActionKeyDown}
				onfocus={() => (videoAreaFocus = 'action')}
				onblur={() => (videoAreaFocus = null)}
				aria-label={$_('tv.back10')}
			>
				<i>fast_rewind</i>
			</button>
			<button
				type="button"
				class="tv-video-action"
				bind:this={videoPlayButton}
				onclick={togglePlay}
				onkeydown={handleVideoActionKeyDown}
				onfocus={() => (videoAreaFocus = 'action')}
				onblur={() => (videoAreaFocus = null)}
				aria-label={videoPaused ? $_('tv.play') : $_('tv.pause')}
			>
				<i>{videoPaused ? 'play_arrow' : 'pause'}</i>
			</button>
			<button
				type="button"
				class="tv-video-action"
				onclick={() => seekBy(10)}
				onkeydown={handleVideoActionKeyDown}
				onfocus={() => (videoAreaFocus = 'action')}
				onblur={() => (videoAreaFocus = null)}
				aria-label={$_('tv.forward10')}
			>
				<i>fast_forward</i>
			</button>
			<div class="tv-video-settings" onfocusout={handleSettingsFocusOut}>
				{#if settingsOpen}
					<div class="tv-video-menu" bind:this={settingsMenu} role="menu">
						<button
							type="button"
							class="tv-video-menu-item"
							role="menuitem"
							onclick={toggleSlowSpeed}
							onkeydown={handleSettingsMenuKeyDown}
							onfocus={() => (videoAreaFocus = 'action')}
							onblur={() => (videoAreaFocus = null)}
							aria-label={$_('tv.speedToggle')}
						>
							<i>speed</i>
							<b class:on={Math.abs(currentSpeed - 1) >= 0.01}>
								×{currentSpeed.toFixed(currentSpeed * 10 === Math.round(currentSpeed * 10) ? 1 : 2)}
							</b>
						</button>
						<button
							type="button"
							class="tv-video-menu-item"
							class:on={rightPanel === 'chapters'}
							role="menuitem"
							onclick={toggleChapters}
							onkeydown={handleSettingsMenuKeyDown}
							onfocus={() => (videoAreaFocus = 'action')}
							onblur={() => (videoAreaFocus = null)}
							aria-label={$_('tv.chapters')}
						>
							<i>format_list_bulleted</i>
						</button>
					</div>
				{/if}
				<button
					type="button"
					class="tv-video-action"
					class:on={settingsOpen || rightPanel === 'chapters' || Math.abs(currentSpeed - 1) >= 0.01}
					bind:this={settingsButton}
					onclick={toggleSettings}
					onkeydown={handleVideoActionKeyDown}
					onfocus={() => (videoAreaFocus = 'action')}
					onblur={() => (videoAreaFocus = null)}
					aria-label={$_('tv.videoSettings')}
					aria-expanded={settingsOpen}
				>
					<i>settings</i>
				</button>
			</div>
			<button
				type="button"
				class="tv-video-action"
				class:on={$activeCaptionTrack !== null}
				onclick={toggleSubtitles}
				onkeydown={handleVideoActionKeyDown}
				onfocus={() => (videoAreaFocus = 'action')}
				onblur={() => (videoAreaFocus = null)}
				aria-label={$_('tv.toggleCaptions')}
			>
				<i>{$activeCaptionTrack !== null ? 'closed_caption' : 'closed_caption_disabled'}</i>
			</button>
			<span class="tv-video-action" class:focused={videoAreaFocus === 'video'}>
				<i>fullscreen</i>
			</span>
		</div>

		<section class="tv-bottom-panel">
			<div class="tv-now-playing">
				<h5>{letterCase(data.video.title)}</h5>
				<div class="tv-now-playing-meta">
					<span class="tv-now-playing-author">{data.video.author}</span>
					{#if publishedLabel(data.video)}
						<span class="tv-now-playing-date">{publishedLabel(data.video)}</span>
					{/if}
				</div>
				{#if transcriptLanguage}
					<div
						class="tv-transcript-lang"
						class:focused={transcriptFocused && canSwitchTranscriptLanguage}
					>
						{#if canSwitchTranscriptLanguage}
							<b class:on={transcriptLanguage === 'en'}>EN</b>
							<b class:on={transcriptLanguage === 'vi'}>VI</b>
						{:else}
							<b class="on">{transcriptLanguage.toUpperCase()}</b>
						{/if}
					</div>
				{/if}
			</div>
			<TvTranscriptPanel
				bind:this={transcriptPanel}
				sentences={transcriptSentences}
				status={transcriptStatus}
				errorText={transcriptError}
				showTimes={transcriptLanguage === 'vi'}
				currentTime={playerCurrentTime}
				onActivate={switchTranscriptLanguage}
				onFocusChange={(focused) => (transcriptFocused = focused)}
				onExit={handleTranscriptExit}
			/>
		</section>

		<aside class="tv-right-panel">
			{#if rightPanel === 'chapters'}
				<TvChaptersPanel
					bind:this={chaptersPanel}
					chapters={data.content.timestamps}
					currentTime={playerCurrentTime}
					onSelect={seekToChapter}
					onExit={focusVideoRightmost}
					onClose={closeChapters}
				/>
			{:else}
				<TvUpNextPanel
					bind:this={upNextPanel}
					title={upNextTitle}
					videos={upNextVideos}
					currentVideoId={data.video.videoId}
					onSelect={playUpNext}
					onExit={focusVideoArea}
				/>
			{/if}
		</aside>
	</div>
{/if}

{#if endScreen}
	<div class="tv-end-screen" transition:fade={{ duration: 150 }}>
		<div class="tv-end-card" bind:this={endScreenEl}>
			{#if endNext}
				<div class="tv-end-next">
					<img
						class="tv-end-thumb"
						src={`https://i.ytimg.com/vi/${endNext.videoId}/mqdefault.jpg`}
						alt=""
					/>
					<div class="tv-end-info">
						<span class="tv-end-countdown">
							{$_('tv.nextVideoIn', { seconds: endCountdown })}
						</span>
						<span class="tv-end-title">{endNext.title}</span>
						{#if endNext.author}<span class="tv-end-author">{endNext.author}</span>{/if}
					</div>
				</div>
			{:else}
				<span class="tv-end-countdown">{$_('tv.noNextVideo')}</span>
			{/if}
			<div class="tv-end-buttons">
				<button type="button" class="tv-end-btn" onclick={replayEnded}>
					<i>replay</i>
					<span>{$_('tv.replay')}</span>
				</button>
				{#if endNext}
					<button type="button" class="tv-end-btn" onclick={playEndNext}>
						<i>skip_next</i>
						<span>{$_('tv.playNextNow')}</span>
					</button>
				{/if}
			</div>
		</div>
	</div>
{/if}

{#if showInfo}
	<article
		id="shown-info"
		transition:fade={{ duration: 180 }}
		bind:this={infoPanel}
		onkeydown={handleInfoKeyDown}
		role="dialog"
		aria-label={data.video.title}
	>
		<div class="tv-drawer-header">
			<div class="tv-header-info">
				<h5 class="tv-video-title">{letterCase(data.video.title)}</h5>
				<div class="tv-video-author">
					{data.video.author}{#if data.video.viewCount > 0}
						<span class="tv-dot">•</span>{compactNumber(data.video.viewCount)}
						{$_('views')}{/if}{#if publishedLabel(data.video)}
						<span class="tv-dot">•</span>{publishedLabel(data.video)}{/if}
				</div>
			</div>

			<div class="tv-actions-row">

				{#if hasVietnameseDub}
					<button
						type="button"
						class="tv-chip"
						class:active={listeningVietnamese}
						onclick={handleToggleAudio}
						aria-label={$_('tv.audioToggle')}
					>
						<i>record_voice_over</i>
						<span>{listeningVietnamese ? $_('tv.audioVietnamese') : $_('tv.audioOriginal')}</span>
					</button>
				{/if}


				<button
					type="button"
					class="tv-chip tv-close-btn"
					aria-label={$_('player.closePlayer')}
					onclick={closeInfo}
				>
					<i>close</i>
				</button>
			</div>
		</div>

		<!-- The description takes the place of the recommended videos, which stay in
		     the layout (hidden) so the drawer keeps the same height. -->
		<div class="tv-drawer-body">
		{#if hasRecommended}
			<div
				class="tv-shelf-section"
				class:lrud-ignore={infoDescriptionOnly}
				class:tv-shelf-hidden={infoDescriptionOnly}
				inert={infoDescriptionOnly}
			>
				<h6 class="tv-shelf-title">{$_('recommendedVideos')}</h6>
				<div class="tv-shelf-row">
					{#each recommendedList as rec, index (`${index}:${rec.videoId}`)}
						{@const thumbUrl = imageHandleCors(getBestLandscapeThumbnail(rec.videoThumbnails))}
						<button type="button" class="rec-card" onclick={() => goToRecommended(rec.videoId)}>
							<div class="rec-thumb-wrap">
								{#if thumbUrl}
									<img src={thumbUrl} alt="" loading="lazy" />
								{:else}
									<div class="rec-thumb-placeholder"><i>play_arrow</i></div>
								{/if}
								{#if rec.lengthSeconds}
									<span class="rec-badge">{videoLength(rec.lengthSeconds)}</span>
								{/if}
							</div>
							<div class="rec-card-title">{rec.title}</div>
							<div class="rec-card-meta">{rec.author}</div>
							{#if publishedLabel(rec)}
								<div class="rec-card-meta">{publishedLabel(rec)}</div>
							{/if}
						</button>
					{/each}
				</div>
			</div>
		{/if}
		{#if infoDescriptionOnly}
			<!-- Focusable so the D-pad can scroll it. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div
				class="tv-description"
				class:tv-description-over={hasRecommended}
				tabindex="0"
				bind:this={descriptionBox}
			>
				{data.video.description || $_('tv.noDescription')}
			</div>
		{/if}
		</div>
	</article>
{/if}

<style>
	.tv-stage {
		display: contents;
	}

	/* 3-panel layout: video top-left (16:9), transcript below it, up next on the right. */
	/* Left column (video over transcript) is 70% wide; the video is centred in it, a little
	   below the top edge. The title row and transcript line up with the video's edges, and
	   their spacing is kept tight so the transcript loses no room to that top gap. */
	.tv-stage,
	.tv-panels {
		--tv-column-width: 70vw;
		--tv-video-width: 61vw;
		--tv-video-top: 1vw;
		--tv-video-height: calc(var(--tv-video-width) * 9 / 16);
		--tv-video-left: calc((var(--tv-column-width) - var(--tv-video-width)) / 2);
	}

	.tv-stage.panels :global(#player-container) {
		position: fixed;
		top: var(--tv-video-top);
		left: var(--tv-video-left);
		width: var(--tv-video-width);
		height: var(--tv-video-height);
		max-width: none;
		max-height: none;
		flex: none;
		z-index: 1;
	}

	/* Subtitles: a lighter background than the player setting, so they cover less of the
	   video; the text shadow keeps them readable. */
	.tv-stage :global(#captions) {
		--cue-bg-color: rgba(0, 0, 0, 0.5) !important;
	}

	/* On the small video: larger than the size scaled from the video (~8.6px), and
	   lower, closer to the bottom edge. */
	.tv-stage.panels :global(#captions) {
		--cue-font-size: 12px !important;
		bottom: 12px !important;
	}

	/* Player shows its own timeline and clock after a seek; the panels have their own UI. */
	.tv-stage.panels :global(#player-controls),
	.tv-stage.panels :global(#mobile-time) {
		display: none !important;
	}

	.tv-panels {
		position: fixed;
		inset: 0;
		z-index: 100;
		pointer-events: none;
		color: #fff;
	}

	.tv-panels > * {
		pointer-events: auto;
	}

	.tv-video-focus {
		position: absolute;
		top: var(--tv-video-top);
		left: var(--tv-video-left);
		width: var(--tv-video-width);
		height: var(--tv-video-height);
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		outline: none;
		box-shadow: none;
	}

	/* No ring around the video: the buttons over it show where the focus is. */
	.tv-video-focus:focus {
		outline: none;
	}

	/* Elapsed / total time at the bottom left of the small video, shown with the buttons. */
	.tv-video-time {
		position: absolute;
		top: calc(var(--tv-video-top) + var(--tv-video-height) - 2rem);
		left: calc(var(--tv-video-left) + 0.5rem);
		display: inline-flex;
		opacity: 0;
		transition: opacity 0.2s ease;
		align-items: center;
		gap: 0.25rem;
		height: 1.5rem;
		padding: 0 0.5rem;
		border-radius: 999px;
		background: rgba(0, 0, 0, 0.7);
		color: #fff;
		font-size: 0.6rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		pointer-events: none;
	}

	.tv-video-time span {
		color: rgba(255, 255, 255, 0.65);
		font-weight: 500;
	}


	/* Small CC and full screen buttons at the bottom right of the video, shown while the
	   video area has focus. Left/Right move between them. */
	.tv-video-actions {
		position: absolute;
		top: calc(var(--tv-video-top) + var(--tv-video-height) - 2rem);
		right: calc(100vw - var(--tv-video-left) - var(--tv-video-width) + 0.5rem);
		display: flex;
		gap: 0.2rem;
		/* Hidden with opacity, not display: a hidden button must still take the focus. */
		opacity: 0;
		transition: opacity 0.2s ease;
	}

	.tv-video-actions.shown,
	.tv-video-time.shown {
		opacity: 1;
	}

	.tv-video-action {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.5rem;
		height: 1.5rem;
		min-width: 0;
		min-height: 0;
		block-size: 1.5rem;
		min-block-size: 0;
		min-inline-size: 0;
		margin: 0;
		padding: 0;
		border: 1.5px solid transparent;
		border-radius: 999px;
		background: rgba(0, 0, 0, 0.7);
		color: #fff;
		box-sizing: border-box;
	}

	.tv-video-action i {
		font-size: 0.95rem;
	}

	.tv-video-action.on i {
		color: var(--primary);
	}

	/* Gear button with its menu (speed, Chapters) opening above it. */
	.tv-video-settings {
		position: relative;
		display: inline-flex;
	}

	.tv-video-menu {
		position: absolute;
		right: 0;
		bottom: calc(100% + 0.3rem);
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		padding: 0.2rem;
		border-radius: 0.6rem;
		background: rgba(0, 0, 0, 0.85);
	}

	.tv-video-menu-item {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.3rem;
		width: 100%;
		height: 1.6rem;
		min-height: 0;
		block-size: 1.6rem;
		min-block-size: 0;
		min-inline-size: 0;
		margin: 0;
		padding: 0 0.5rem;
		border: 1.5px solid transparent;
		border-radius: 0.45rem;
		background: transparent;
		color: #fff;
		font-size: 0.65rem;
		font-weight: 600;
		text-transform: none;
		white-space: nowrap;
		box-sizing: border-box;
	}

	.tv-video-menu-item i {
		font-size: 0.9rem;
	}

	.tv-video-menu-item b {
		font-variant-numeric: tabular-nums;
	}

	.tv-video-menu-item.on i,
	.tv-video-menu-item b.on {
		color: var(--primary);
	}

	.tv-video-menu-item:focus {
		outline: none;
		border-color: var(--primary);
		background: rgba(255, 255, 255, 0.12);
	}

	.tv-video-action:focus,
	.tv-video-action.focused {
		outline: none;
		border-color: var(--primary);
		background: rgba(0, 0, 0, 0.85);
	}

	.tv-bottom-panel {
		position: absolute;
		left: 0;
		top: calc(var(--tv-video-top) + var(--tv-video-height));
		bottom: 0;
		/* BeerCSS gives a section after another element a 1rem top margin (a gap under the
		   video), with a selector too specific to outrank without !important. */
		margin: 0 !important;
		width: var(--tv-column-width);
		display: flex;
		flex-direction: column;
		/* Text inside (title row, transcript) has 0.6rem of its own, so its left edge lines up
		   with the video; on the right it runs on to the panel edge. */
		padding: 0.3rem 0.4rem 0.1rem calc(var(--tv-video-left) - 0.6rem);
		box-sizing: border-box;
		background: #0e0e12;
		border-top: 1px solid rgba(255, 255, 255, 0.08);
	}

	/* Title (two lines) | channel over date | transcript language, all centred on one axis. */
	.tv-now-playing {
		display: flex;
		align-items: center;
		gap: 0.9rem;
		min-width: 0;
		padding: 0 0.6rem 0.25rem;
	}

	.tv-now-playing h5 {
		flex: 1;
		margin: 0;
		min-width: 0;
		font-size: 0.8rem;
		font-weight: 700;
		line-height: 1.3;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.tv-now-playing-meta {
		flex-shrink: 0;
		max-width: 32%;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		justify-content: center;
		gap: 0.1rem;
		text-align: right;
		line-height: 1.3;
	}

	.tv-transcript-lang {
		flex-shrink: 0;
		/* Sits close to the channel and date beside it. */
		margin-left: -0.4rem;
		display: inline-flex;
		align-items: center;
		gap: 0.15rem;
		padding: 0.1rem;
		border: 2px solid transparent;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.08);
		font-size: 0.65rem;
	}

	.tv-transcript-lang.focused {
		border-color: var(--primary);
	}

	.tv-transcript-lang b {
		padding: 0.05rem 0.45rem;
		border-radius: 999px;
		font-weight: 700;
		color: rgba(255, 255, 255, 0.5);
	}

	.tv-transcript-lang b.on {
		background: var(--primary);
		color: var(--on-primary);
	}


	.tv-now-playing-meta span {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tv-now-playing-author {
		font-size: 0.72rem;
		font-weight: 600;
		color: rgba(255, 255, 255, 0.85);
	}

	.tv-now-playing-date {
		font-size: 0.66rem;
		color: rgba(255, 255, 255, 0.5);
	}

	.tv-right-panel {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
		left: var(--tv-column-width);
		/* Same BeerCSS 1rem top margin as the bottom panel. */
		margin: 0 !important;
		box-sizing: border-box;
		background: #16161b;
		border-left: 1px solid rgba(255, 255, 255, 0.08);
	}

	/* End screen of a History video: a compact card in the middle of the screen with the
	   next video (countdown, thumbnail, title, channel) above Replay and Play now. */
	.tv-end-screen {
		position: fixed;
		inset: 0;
		z-index: 110;
		display: flex;
		align-items: center;
		justify-content: center;
		background: rgba(0, 0, 0, 0.6);
		color: #fff;
	}

	.tv-end-card {
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
		width: 30rem;
		padding: 1.1rem;
		box-sizing: border-box;
		border-radius: 1rem;
		background: rgba(24, 24, 30, 0.96);
		box-shadow: 0 0.5rem 2rem rgba(0, 0, 0, 0.5);
	}

	.tv-end-next {
		display: flex;
		gap: 0.9rem;
		align-items: center;
	}

	.tv-end-thumb {
		flex: none;
		width: 11rem;
		aspect-ratio: 16 / 9;
		object-fit: cover;
		border-radius: 0.5rem;
	}

	.tv-end-info {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		min-width: 0;
	}

	.tv-end-countdown {
		font-size: 0.85rem;
		font-weight: 600;
		color: #8ab4f8;
	}

	.tv-end-title {
		font-size: 0.95rem;
		font-weight: 600;
		line-height: 1.3;
		max-height: 2.6em;
		overflow: hidden;
	}

	.tv-end-author {
		font-size: 0.8rem;
		opacity: 0.7;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tv-end-buttons {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.tv-end-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		height: 2.6rem;
		padding: 0 1rem;
		border: none;
		border-radius: 0.6rem;
		background: rgba(255, 255, 255, 0.1);
		color: #fff;
		font-size: 0.95rem;
		cursor: pointer;
	}

	.tv-end-btn i {
		font-size: 1.25rem;
	}

	.tv-end-btn:focus,
	.tv-end-btn:focus-visible {
		outline: none;
		background: #fff;
		color: #111;
	}

	/* Info drawer (full screen): one compact control row, then recommended videos. */
	#shown-info {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 101;
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		max-height: 62%;
		padding: 0.6rem 1.25rem 0.5rem;
		box-sizing: border-box;
		background: rgba(14, 14, 18, 0.97);
		border-top: 1px solid rgba(255, 255, 255, 0.12);
		border-radius: 1rem 1rem 0 0;
		box-shadow: 0 -12px 40px rgba(0, 0, 0, 0.8);
		color: #fff;
	}

	.tv-drawer-header {
		display: flex;
		align-items: center;
		gap: 1rem;
		flex-shrink: 0;
	}

	.tv-header-info {
		flex: 1;
		min-width: 0;
	}

	.tv-video-title {
		margin: 0;
		font-size: 0.95rem;
		font-weight: 700;
		line-height: 1.3;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tv-video-author {
		margin: 0.1rem 0 0;
		font-size: 0.72rem;
		color: rgba(255, 255, 255, 0.65);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tv-dot {
		margin: 0 0.35rem;
		opacity: 0.6;
	}

	.tv-actions-row {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-shrink: 0;
	}

	/* Small pill buttons; sizes are explicit to override BeerCSS button defaults. */
	.tv-chip {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.3rem;
		height: 1.75rem;
		min-height: 0;
		min-width: 0;
		block-size: 1.75rem;
		min-block-size: 0;
		min-inline-size: 0;
		margin: 0;
		padding: 0 0.65rem;
		border: 2px solid transparent;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.1);
		color: #fff;
		font-size: 0.72rem;
		font-weight: 600;
		line-height: 1;
		text-transform: none;
		box-shadow: none;
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease;
	}

	.tv-chip i {
		font-size: 1rem;
		inline-size: 1rem;
		block-size: 1rem;
	}

	.tv-chip.active {
		background: var(--primary);
		color: var(--on-primary);
	}

	.tv-chip:focus {
		outline: none;
		border-color: #fff;
	}


	/* Fullscreen: the clock row (with the paused button bar) sits above the timeline. */
	.tv-stage:not(.panels) :global(#player-controls) {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 0 1.25rem 1.25rem 1.25rem;
	}

	.tv-stage:not(.panels) :global(#player-controls > nav) {
		order: -1;
		align-items: flex-end;
		margin: 0;
	}

	.tv-bar {
		display: flex;
		align-items: flex-end;
		gap: 0.4rem;
		outline: none;
	}

	.tv-bar-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		height: 2rem;
		min-height: 0;
		block-size: 2rem;
		min-block-size: 0;
		min-width: 0;
		min-inline-size: 0;
		margin: 0;
		padding: 0 0.75rem;
		border: 2px solid transparent;
		border-radius: 999px;
		background: rgba(20, 20, 24, 0.78);
		color: #fff;
		font-size: 0.8rem;
		font-weight: 600;
		line-height: 1;
		text-transform: none;
		box-shadow: none;
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease,
			transform 0.15s ease;
	}

	.tv-bar-btn i {
		font-size: 1.15rem;
		inline-size: 1.15rem;
		block-size: 1.15rem;
	}

	/* Round, icon-only buttons (previous video, captions). */
	.tv-bar-btn.icon-only {
		width: 2rem;
		inline-size: 2rem;
		padding: 0;
		justify-content: center;
	}

	.tv-bar-btn.active {
		color: var(--primary);
	}

	.tv-bar-btn:focus {
		outline: none;
		background: #fff;
		color: #111;
		transform: scale(1.06);
	}

	.tv-speed-wrap {
		position: relative;
	}

	/* Vertical speed list that opens upwards from the speed button, about as wide as it. */
	.tv-speed-menu {
		position: absolute;
		left: 0;
		bottom: calc(100% + 0.4rem);
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		width: max-content;
		min-width: 5.5rem;
		padding: 0.3rem;
		border-radius: 0.75rem;
		background: rgba(20, 20, 24, 0.9);
		box-shadow: 0 0.5rem 1.25rem rgba(0, 0, 0, 0.45);
	}

	.tv-speed-menu-title {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		padding: 0.15rem 0.45rem 0.25rem 0.45rem;
		color: rgba(255, 255, 255, 0.6);
		font-size: 0.65rem;
		font-weight: 600;
	}

	.tv-speed-menu-title i {
		font-size: 0.85rem;
		inline-size: 0.85rem;
		block-size: 0.85rem;
	}

	.tv-speed-option {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: flex-start;
		gap: 0.3rem;
		width: 100%;
		height: 1.7rem;
		min-height: 0;
		block-size: 1.7rem;
		min-block-size: 0;
		min-width: 0;
		min-inline-size: 0;
		margin: 0;
		padding: 0 0.5rem 0 0.4rem;
		border: none;
		border-radius: 0.45rem;
		background: transparent;
		color: #fff;
		font-size: 0.8rem;
		font-weight: 600;
		text-transform: none;
		box-shadow: none;
	}

	.tv-speed-option i {
		width: 0.95rem;
		inline-size: 0.95rem;
		block-size: 0.95rem;
		font-size: 0.95rem;
		color: var(--primary);
	}

	.tv-speed-option.selected {
		color: var(--primary);
	}

	.tv-speed-option:focus {
		outline: none;
		background: #fff;
		color: #111;
	}

	.tv-speed-option:focus i {
		color: #111;
	}

	.tv-close-btn {
		width: 1.75rem;
		padding: 0;
	}

	.tv-drawer-body {
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}

	.tv-shelf-hidden {
		visibility: hidden;
	}

	/* Over the hidden recommended videos, filling their space. */
	.tv-description-over {
		position: absolute;
		inset: 0;
	}

	.tv-description {
		min-height: 0;
		overflow-y: auto;
		padding: 0.4rem 0.5rem;
		border-radius: 0.5rem;
		font-size: 0.8rem;
		line-height: 1.5;
		color: rgba(255, 255, 255, 0.85);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		scrollbar-width: none;
		outline: none;
	}

	.tv-description:focus-visible {
		box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.35);
	}

	.tv-shelf-section {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		min-height: 0;
	}

	.tv-shelf-title {
		margin: 0;
		font-size: 0.68rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: rgba(255, 255, 255, 0.6);
	}

	.tv-shelf-row {
		display: flex;
		gap: 0.75rem;
		overflow-x: auto;
		overflow-y: hidden;
		padding: 0.2rem 0.2rem 0.3rem;
		scrollbar-width: none;
	}

	/* Recommended video card: 16:9 thumbnail, two-line title, channel. */
	.rec-card {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		justify-content: flex-start;
		flex-shrink: 0;
		width: 11.5rem;
		gap: 0;
		height: auto;
		block-size: auto;
		min-block-size: 0;
		margin: 0;
		padding: 0.25rem;
		border: 2px solid transparent;
		border-radius: 0.6rem;
		background: transparent;
		color: #fff;
		text-align: left;
		text-transform: none;
		white-space: normal;
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease;
	}

	.rec-card:focus {
		outline: none;
		border-color: var(--primary);
		background: rgba(255, 255, 255, 0.12);
	}

	.rec-thumb-wrap {
		position: relative;
		width: 100%;
		aspect-ratio: 16 / 9;
		border-radius: 0.4rem;
		overflow: hidden;
		background: #222;
	}

	.rec-thumb-wrap img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.rec-thumb-placeholder {
		width: 100%;
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		color: rgba(255, 255, 255, 0.4);
	}

	.rec-badge {
		position: absolute;
		right: 0.25rem;
		bottom: 0.25rem;
		padding: 0 0.3rem;
		border-radius: 0.25rem;
		background: rgba(0, 0, 0, 0.85);
		font-size: 0.62rem;
		font-weight: 600;
		line-height: 1.4;
	}

	.rec-card-title {
		margin: 0.35rem 0.1rem 0;
		font-size: 0.74rem;
		font-weight: 600;
		line-height: 1.3;
		min-height: 2.6em;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.rec-card-meta {
		margin: 0.1rem 0.1rem 0;
		font-size: 0.64rem;
		color: rgba(255, 255, 255, 0.6);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
