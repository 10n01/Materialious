<script lang="ts" module>
	import type { TrendingCategory as Category } from '#lib/api/youtubejs/trending';
	import type { FeedItems } from '#lib/feed';

	// Survives leaving the page, so Back from a video returns to the same tab
	// and the same list (Music is a new random pick on every load).
	let rememberedTab: Category = 'news';
	let shownList: { tab: Category; items: FeedItems } | undefined;
	let openedVideo = false;
</script>

<script lang="ts">
	import ItemsList from '#lib/components/layout/ItemsList.svelte';
	import { getTrendingYTjs, type TrendingCategory } from '#lib/api/youtubejs/trending';
	import { onDestroy, onMount } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { _ } from '#lib/i18n/index';
	import { skipHistoryFor } from '#lib/watch';
	import { captionsOffVideoIds } from '#lib/player/captions';

	const tabs: { id: TrendingCategory; label: string; icon: string }[] = [
		{ id: 'news', label: 'tv.trendingNews', icon: 'newspaper' },
		{ id: 'finance', label: 'tv.trendingFinance', icon: 'show_chart' },
		{ id: 'music', label: 'tv.trendingMusic', icon: 'music_note' },
		{ id: 'karaoke', label: 'tv.trendingKaraoke', icon: 'mic' },
		{ id: 'sports', label: 'tv.trendingSports', icon: 'sports_soccer' }
	];

	let activeTab: TrendingCategory = $state(rememberedTab);
	let items: FeedItems = $state([]);
	let status: 'loading' | 'ready' | 'error' = $state('loading');
	// Ignores a slow response for a tab the user has already left.
	let requestId = 0;

	async function load(tab: TrendingCategory) {
		activeTab = tab;
		rememberedTab = tab;
		status = 'loading';
		const id = ++requestId;
		try {
			const result = await getTrendingYTjs(tab);
			if (id !== requestId) return;
			items = result;
			shownList = { tab, items: result };
			status = 'ready';
		} catch (error) {
			if (id !== requestId) return;
			console.error('[Materialious] Trending failed', error);
			status = 'error';
		}
	}

	onMount(() => {
		const backFromVideo = openedVideo;
		openedVideo = false;
		if (backFromVideo && shownList?.tab === activeTab) {
			items = shownList.items;
			status = 'ready';
			return;
		}
		load(activeTab);
	});

	// A tab that keeps focus for a second loads by itself, without OK.
	const FOCUS_LOAD_MS = 1000;
	let focusTimer: ReturnType<typeof setTimeout> | null = null;

	function cancelFocusLoad() {
		if (focusTimer) clearTimeout(focusTimer);
		focusTimer = null;
	}

	function scheduleFocusLoad(tab: TrendingCategory) {
		cancelFocusLoad();
		if (tab === activeTab) return;
		focusTimer = setTimeout(() => {
			focusTimer = null;
			if (tab !== activeTab) load(tab);
		}, FOCUS_LOAD_MS);
	}

	onDestroy(cancelFocusLoad);

	// Videos opened from Trending stay out of the watch history.
	beforeNavigate(({ to }) => {
		const routeId = to?.route.id ?? '';
		const videoId = to?.params?.slug;
		if (videoId && (routeId.endsWith('/tv/[slug]') || routeId.endsWith('/watch/[slug]'))) {
			skipHistoryFor(videoId);
			// Songs play without subtitles.
			if (activeTab === 'music' || activeTab === 'karaoke') captionsOffVideoIds.add(videoId);
			openedVideo = true;
		}
	});
</script>

<div class="trending-page">
	<nav class="trending-tabs" aria-label={$_('pages.trending')}>
		{#each tabs as tab (tab.id)}
			<button
				class="trending-tab"
				class:selected={activeTab === tab.id}
				aria-pressed={activeTab === tab.id}
				onclick={() => {
					cancelFocusLoad();
					if (activeTab !== tab.id || status === 'error') load(tab.id);
				}}
				onfocus={() => scheduleFocusLoad(tab.id)}
				onblur={cancelFocusLoad}
			>
				<i>{tab.icon}</i>
				<span>{$_(tab.label)}</span>
			</button>
		{/each}
	</nav>

	{#if status === 'loading'}
		<div class="trending-status"><progress class="circle"></progress></div>
	{:else if status === 'error'}
		<div class="trending-status">
			<p>{$_('tv.trendingFailed')}</p>
		</div>
	{:else}
		{#key activeTab}
			<ItemsList {items} tvGrid />
		{/key}
	{/if}
</div>

<style>
	/* Tabs stay visible; the grid's rows shrink so tabs + 2 rows fill the screen. */
	:global(main:has(.trending-page)) {
		--tv-grid-offset: 2.6rem;
	}

	/* main has 8px top padding: stick 8px higher and pad by 8px so no row
	   text shows above the bar while scrolling. */
	.trending-tabs {
		position: sticky;
		top: -8px;
		z-index: 20;
		display: flex;
		gap: 0.5rem;
		height: calc(2.6rem + 8px);
		margin: -8px 0 0 0;
		padding: calc(0.3rem + 8px) 0.9rem 0.3rem 0.9rem;
		align-items: center;
		background: var(--surface);
	}

	.trending-tab {
		margin: 0;
		height: 1.8rem;
		padding: 0 0.85rem;
		border-radius: 1rem;
		font-size: 0.72rem;
		background: var(--surface-container-high);
		color: var(--on-surface);
	}

	.trending-tab i {
		font-size: 1rem;
	}

	.trending-tab.selected {
		background: var(--primary-container);
		color: var(--on-primary-container);
	}

	.trending-tab:focus {
		outline: 2px solid var(--primary);
		outline-offset: 2px;
	}

	.trending-status {
		display: flex;
		justify-content: center;
		align-items: center;
		min-height: 60vh;
		text-align: center;
		color: var(--on-surface-variant);
		font-size: 0.8rem;
	}
</style>
