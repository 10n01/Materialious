<script lang="ts">
	import Player from '#lib/components/player/Player.svelte';
	import { letterCase } from '#lib/letterCasing';
	import Mousetrap from 'mousetrap';
	import { onDestroy, onMount, tick } from 'svelte';
	import { _ } from '#lib/i18n/index';
	import {
		playlistCacheStore,
		activeCaptionTrack,
		playerAudioLanguage,
		playerAudioOptions
	} from '#lib/store';
	import { selectAudio, toggleSubtitles } from '#lib/player/index';
	import { fade } from 'svelte/transition';
	import { goto } from '$app/navigation';
	import { resolveWatchPath } from '#lib/paths';
	import { imageHandleCors, getBestLandscapeThumbnail } from '#lib/images';
	import { videoLength } from '#lib/numbers';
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
		type TranscriptSentence
	} from '#lib/player/transcript';
	import { translateTranscript } from '#lib/player/translate';
	import TvTranscriptPanel from '#lib/components/tv/TvTranscriptPanel.svelte';
	import TvUpNextPanel from '#lib/components/tv/TvUpNextPanel.svelte';

	let { data } = $props();

	let playerElement: HTMLMediaElement | undefined = $state();
	let showInfo = $state(false);
	let infoPanel: HTMLElement | undefined = $state();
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
	const recommendedList = $derived(data.video.recommendedVideos ?? []);
	const hasRecommended = $derived(recommendedList.length > 0);
	const speeds = [0.75, 1.0, 1.25, 1.5, 2.0];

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

	// Back while watching full screen switches to the 3-panel browse layout (video,
	// up next, transcript); Back again leaves the video. The video keeps playing.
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
							transcriptSentences = partial;
							shown();
						}
					);
				} catch (error) {
					console.error('Transcript translation failed', error);
					if (transcriptKey !== key) return;
					transcriptSentences = [];
					transcriptError = 'Không dịch được sang tiếng Việt. Bấm OK để xem tiếng Anh';
					transcriptStatus = 'error';
					return;
				}
				if (transcriptKey !== key) return;
				transcriptSentences = sentences;
				shown();
				return;
			}
			transcriptSentences = sentences;
			transcriptStatus = sentences.length > 0 ? 'ready' : 'empty';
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
		mode = 'panels';
		tick().then(focusVideoArea);
	}

	function enterFullscreen() {
		swallowEnterKeyUp = true;
		mode = 'fullscreen';
		(document.activeElement as HTMLElement | null)?.blur();
	}

	function handleBack(): boolean {
		if (showInfo) {
			closeInfo();
			return true;
		}
		if (mode === 'fullscreen') {
			enterPanels();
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

	function handleVideoFocusKeyDown(event: KeyboardEvent) {
		if (wakeVideoControls(event)) return;
		if (!event.key.startsWith('Arrow')) return;
		event.preventDefault();
		if (event.key === 'ArrowDown') transcriptPanel?.focus();
		else if (event.key === 'ArrowRight') upNextPanel?.focus();
		else if (event.key === 'ArrowLeft') videoActionButtons().at(-1)?.focus();
	}

	// Buttons at the bottom right of the video (−10s, play/pause, +10s, CC), then the
	// full screen one, which is the video itself. Left/Right move along the row.
	function videoActionButtons(): HTMLButtonElement[] {
		return [...(videoActions?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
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
		if (direction === 'right' && upNextPanel?.focus()) return;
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
		return () => {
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

	function openInfo() {
		showInfo = true;
		resetAutoHideTimer();
		if (playerElement) currentSpeed = playerElement.playbackRate || 1.0;

		tick().then(() => {
			const focusTarget = infoPanel?.querySelector<HTMLElement>('.tv-chip');
			if (focusTarget) {
				focusTarget.focus();
				focusTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
		});
	}

	function closeInfo() {
		if (autoHideTimer) clearTimeout(autoHideTimer);
		showInfo = false;
		(document.activeElement as HTMLElement | null)?.blur();
	}

	function setSpeed(speed: number) {
		if (playerElement) {
			playerElement.playbackRate = speed;
			currentSpeed = speed;
		}
		resetAutoHideTimer();
	}

	function handleToggleCC() {
		toggleSubtitles();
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
		showControls = false;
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

	onMount(() => {
		if (playerElement) currentSpeed = playerElement.playbackRate || 1.0;

		const removeBackHandler = pushBackHandler(handleBack);

		Mousetrap.bind(
			'down',
			() => {
				if (inPanels() || showInfo) return true;
				openInfo();
				return false;
			},
			'keyup'
		);

		Mousetrap.bind(
			'up',
			() => {
				if (inPanels()) return true;
				if (!showInfo) {
					openInfo();
					return false;
				}
				return true;
			},
			'keyup'
		);

		Mousetrap.bind('right', () => startSeeking('right'), 'keydown');
		Mousetrap.bind('right', stopSeeking, 'keyup');
		Mousetrap.bind('left', () => startSeeking('left'), 'keydown');
		Mousetrap.bind('left', stopSeeking, 'keyup');

		Mousetrap.bind(
			'esc',
			() => (handleBack() ? false : true),
			'keyup'
		);

		Mousetrap.bind(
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

		return removeBackHandler;
	});

	onDestroy(() => {
		if (autoHideTimer) clearTimeout(autoHideTimer);
		Mousetrap.unbind(['up', 'down', 'left', 'right', 'enter', 'esc']);
	});
</script>

<div class="tv-stage" class:panels={mode === 'panels'}>
	{#key data.video.videoId}
		<Player
			bind:playerElement
			bind:currentTime
			bind:userManualSeeking
			isEmbed={true}
			{data}
			showControls={mode === 'fullscreen' && showControls}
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
				aria-label="Lùi 10 giây"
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
				aria-label={videoPaused ? 'Phát' : 'Tạm dừng'}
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
				aria-label="Tới 10 giây"
			>
				<i>fast_forward</i>
			</button>
			<button
				type="button"
				class="tv-video-action tv-video-speed"
				class:on={Math.abs(currentSpeed - 1) >= 0.01}
				onclick={toggleSlowSpeed}
				onkeydown={handleVideoActionKeyDown}
				onfocus={() => (videoAreaFocus = 'action')}
				onblur={() => (videoAreaFocus = null)}
				aria-label="Tốc độ phát 1.0 hoặc 0.9"
			>
				×{currentSpeed.toFixed(currentSpeed * 10 === Math.round(currentSpeed * 10) ? 1 : 2)}
			</button>
			<button
				type="button"
				class="tv-video-action"
				class:on={$activeCaptionTrack !== null}
				onclick={toggleSubtitles}
				onkeydown={handleVideoActionKeyDown}
				onfocus={() => (videoAreaFocus = 'action')}
				onblur={() => (videoAreaFocus = null)}
				aria-label="Bật hoặc tắt phụ đề"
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
				<span>{data.video.author}</span>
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
			<TvUpNextPanel
				bind:this={upNextPanel}
				title={upNextTitle}
				videos={upNextVideos}
				currentVideoId={data.video.videoId}
				onSelect={playUpNext}
				onExit={focusVideoArea}
			/>
		</aside>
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
					{data.video.author}{#if publishedLabel(data.video)}
						<span class="tv-dot">•</span>{publishedLabel(data.video)}{/if}
				</div>
			</div>

			<div class="tv-actions-row">
				<button
					type="button"
					class="tv-chip"
					class:active={$activeCaptionTrack !== null}
					onclick={handleToggleCC}
					aria-label="Bật hoặc tắt phụ đề"
				>
					<i>{$activeCaptionTrack !== null ? 'closed_caption' : 'closed_caption_disabled'}</i>
					<span>CC</span>
				</button>

				{#if hasVietnameseDub}
					<button
						type="button"
						class="tv-chip"
						class:active={listeningVietnamese}
						onclick={handleToggleAudio}
						aria-label="Chuyển giữa âm thanh gốc và lồng tiếng Việt"
					>
						<i>record_voice_over</i>
						<span>{listeningVietnamese ? 'Tiếng Việt' : 'Gốc'}</span>
					</button>
				{/if}

				<div class="tv-speed-group" role="group" aria-label="Tốc độ">
					<i>speed</i>
					{#each speeds as s (s)}
						<button
							type="button"
							class="tv-chip tv-speed-chip"
							class:active={Math.abs(currentSpeed - s) < 0.05}
							onclick={() => setSpeed(s)}
						>
							{s}x
						</button>
					{/each}
				</div>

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

		{#if hasRecommended}
			<div class="tv-shelf-section">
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
	</article>
{/if}

<style>
	.tv-stage {
		display: contents;
	}

	/* 3-panel layout: video top-left (16:9), transcript below it, up next on the right. */
	/* Left column (video over transcript) is 70% wide; the video is centred in it. */
	.tv-stage,
	.tv-panels {
		--tv-column-width: 70vw;
		--tv-video-width: 61vw;
		--tv-video-height: calc(var(--tv-video-width) * 9 / 16);
		--tv-video-left: calc((var(--tv-column-width) - var(--tv-video-width)) / 2);
	}

	.tv-stage.panels :global(#player-container) {
		position: fixed;
		top: 0;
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

	/* On the small video: a bit larger than the size scaled from the video (~8.6px), and
	   lower, closer to the bottom edge. */
	.tv-stage.panels :global(#captions) {
		--cue-font-size: 10.5px !important;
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
		top: 0;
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
		top: calc(var(--tv-video-height) - 2rem);
		left: calc(var(--tv-video-left) + 0.5rem);
		display: inline-flex;
		opacity: 0;
		transition: opacity 0.2s ease;
		align-items: center;
		gap: 0.25rem;
		height: 1.5rem;
		padding: 0 0.55rem;
		border-radius: 999px;
		background: rgba(0, 0, 0, 0.7);
		color: #fff;
		font-size: 0.7rem;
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
		top: calc(var(--tv-video-height) - 2rem);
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

	.tv-video-action.on i,
	.tv-video-speed.on {
		color: var(--primary);
	}

	/* Speed label instead of an icon, a bit wider for "0.9×". */
	.tv-video-speed {
		width: auto;
		min-width: 1.5rem;
		padding: 0 0.4rem;
		font-size: 0.62rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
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
		top: var(--tv-video-height);
		bottom: 0;
		width: var(--tv-column-width);
		display: flex;
		flex-direction: column;
		padding: 0.5rem 1rem 0.25rem;
		box-sizing: border-box;
		background: #0e0e12;
		border-top: 1px solid rgba(255, 255, 255, 0.08);
	}

	.tv-now-playing {
		display: flex;
		align-items: baseline;
		gap: 0.6rem;
		min-width: 0;
		padding: 0 0.6rem 0.25rem;
		border-bottom: 1px solid rgba(255, 255, 255, 0.08);
	}

	.tv-now-playing h5 {
		margin: 0;
		min-width: 0;
		font-size: 0.9rem;
		font-weight: 700;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tv-transcript-lang {
		flex-shrink: 0;
		margin-left: auto;
		align-self: center;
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


	.tv-now-playing span {
		flex-shrink: 0;
		max-width: 35%;
		font-size: 0.75rem;
		color: rgba(255, 255, 255, 0.6);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tv-right-panel {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
		left: var(--tv-column-width);
		box-sizing: border-box;
		background: #16161b;
		border-left: 1px solid rgba(255, 255, 255, 0.08);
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

	.tv-speed-group {
		display: inline-flex;
		align-items: center;
		gap: 0.1rem;
		padding: 0 0.15rem 0 0.5rem;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.06);
	}

	.tv-speed-group > i {
		font-size: 1rem;
		color: rgba(255, 255, 255, 0.6);
		margin-right: 0.15rem;
	}

	.tv-speed-chip {
		padding: 0 0.45rem;
		background: transparent;
	}

	.tv-close-btn {
		width: 1.75rem;
		padding: 0;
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
