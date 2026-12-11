<script lang="ts" module>
	import { activeCaptionTrack, playerDefaultSubtitleLanguage } from '#lib/store';
	import { get } from 'svelte/store';
	import { addToast } from '../Toast.svelte';
	import { parseResponse, CaptionsRenderer } from 'media-captions';
	import type { Captions } from '#lib/api/model';
	import { pickDefaultCaption } from '#lib/player/captions';

	let renderer: CaptionsRenderer | undefined;

	// Keyed by caption label: several tracks can share a language_code
	// (e.g. "English" and "English (auto-generated)" are both "en").
	let captionTracks: Record<string, string> = {};
	let availableCaptions: Captions[] = [];

	export function setTextTrackVisibility(visible: boolean) {
		if (!visible) {
			activeCaptionTrack.set(null);
			return;
		}
		// Re-apply the currently active track (or default language) so visibility
		// toggling stays in sync with the single source of truth.
		const active = get(activeCaptionTrack);
		if (active) {
			void selectTextTrack(active);
		}
	}

	// Fetch caption data for a track, identified by its label. An empty label picks
	// the default track (preferred language, then manual, then English auto-generated).
	export async function selectTextTrack(label: string) {
		if (!label) {
			label = pickDefaultCaption(availableCaptions, get(playerDefaultSubtitleLanguage))?.label ?? '';
		}
		if (!label || !captionTracks[label]) return;

		const resp = await fetch(captionTracks[label], { method: 'GET' });
		if (!resp.ok) {
			addToast({
				data: {
					text: 'Unable to fetch captions'
				}
			});
			return;
		}

		try {
			renderer?.changeTrack(await parseResponse(resp));
			activeCaptionTrack.set(label);
		} catch {
			addToast({
				data: {
					text: 'Unable to fetch captions'
				}
			});
		}
	}
</script>

<script lang="ts">
	import type { VideoPlay } from '#lib/api/model';
	import { onDestroy, onMount } from 'svelte';
	import { getCaptionUrl } from '#lib/player/captions';
	import { subtitleSettings, playerCCByDefault } from '#lib/store';
	import 'media-captions/styles/captions.css';

	let {
		video,
		currentTime = $bindable(),
		showControls = $bindable()
	}: {
		video: VideoPlay;
		currentTime: number;
		showControls: boolean;
	} = $props();

	let captionElement: HTMLElement | undefined = $state();
	let hasTracks = $state(false);

	let trackVisible = $derived(hasTracks && $activeCaptionTrack !== null);

	onMount(async () => {
		if (video.captions) {
			for (const caption of video.captions) {
				const captionUrl = getCaptionUrl(caption, video.fallbackPatch);

				if (!captionUrl) continue;

				captionTracks[caption.label] = captionUrl;
				availableCaptions.push(caption);
			}
			hasTracks = Object.keys(captionTracks).length > 0;
		}

		if (captionElement) {
			renderer = new CaptionsRenderer(captionElement);
		}

		// Turn subtitles on at load when enabled by default. If the preferred language
		// is missing, fall back to a manual track, then English (auto-generated).
		if (hasTracks && get(playerCCByDefault)) {
			await selectTextTrack('');
		}
	});

	onDestroy(() => {
		captionTracks = {};
		availableCaptions = [];
		activeCaptionTrack.set(null);
	});

	let captionStyle = $derived({
		'--cue-color': $subtitleSettings.color,
		'--cue-bg-color': $subtitleSettings.backgroundColor,
		'--cue-font-size': `calc(var(--overlay-height) / 100 * ${$subtitleSettings.fontSize})`,
		'--cue-text-shadow': $subtitleSettings.textShadow,
		'--cue-font-family': $subtitleSettings.fontFamily ?? 'inherit',
		'--cue-text-align': $subtitleSettings.alignment ?? 'center'
	} as Record<string, string>);

	$effect(() => {
		if (!renderer) return;
		// Apply subtitle timing offset (positive = delay subtitles).
		const offset = $subtitleSettings.offset ?? 0;
		renderer.currentTime = (currentTime ?? 0) - offset;
	});
</script>

<div
	id="captions"
	class:controls-shown={showControls}
	class:hide={!trackVisible}
	bind:this={captionElement}
	style="left: 50%;bottom: {showControls
		? '80px'
		: '30px'};transform: translateX(-50%);{Object.entries(captionStyle)
		.map(([k, v]) => `${k}:${v};`)
		.join('')}"
></div>

<style>
	#captions {
		--overlay-padding: 1%;
		--cue-line-height: calc(var(--cue-font-size) * 1.2);
		--cue-padding-x: calc(var(--cue-font-size) * 0.6);
		--cue-padding-y: calc(var(--cue-font-size) * 0.4);
		text-align: var(--cue-text-align);

		position: absolute;
		z-index: 1;
		pointer-events: none;
	}

	@media screen and (max-width: 1000px) {
		#captions {
			/* Keep captions visible above controls on mobile instead of hiding them. */
			display: block !important;
		}
	}
</style>
