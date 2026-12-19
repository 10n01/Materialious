<script lang="ts" module>
	import type { TrendingCategory as Category } from '#lib/api/youtubejs/trending';
	import type { FeedItems } from '#lib/feed';

	// Survives leaving the page, so Back from a video returns to the same tab
	// and the same list.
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
	import { delayHistoryFor } from '#lib/watch';
	import { captionsOffVideoIds } from '#lib/player/captions';
	import { focusLeftNav, isAndroidTv } from '#lib/utils';

	const tabs: { id: TrendingCategory; label: string; icon: string }[] = [
		{ id: 'news', label: 'tv.trendingNews', icon: 'newspaper' },
		{ id: 'finance', label: 'tv.trendingFinance', icon: 'show_chart' },
		{ id: 'business', label: 'tv.trendingBusiness', icon: 'smart_toy' },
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

	// TV focus order: Left/Right move along the tabs in order (Left from the first one
	// goes to the menu), Down enters the grid at its first video, and Up from the grid's
	// top row comes back to the selected tab. Without this the WebView picked the nearest
	// thing on screen: another tab (which then loaded by itself), the menu, or nothing.
	let tabsElement: HTMLElement | undefined = $state();

	function tabButtons(): HTMLElement[] {
		return Array.from(tabsElement?.querySelectorAll<HTMLElement>('.trending-tab') ?? []);
	}

	function focusSelectedTab(): boolean {
		const tab = tabsElement?.querySelector<HTMLElement>('.trending-tab.selected');
		tab?.focus();
		return !!tab;
	}

	function handleTabKeyDown(event: KeyboardEvent, index: number, tab: TrendingCategory) {
		if (!isAndroidTv() || !event.key.startsWith('Arrow')) return;
		event.preventDefault();
		if (event.key === 'ArrowLeft') {
			if (index > 0) tabButtons()[index - 1]?.focus();
			else focusLeftNav();
		} else if (event.key === 'ArrowRight') {
			tabButtons()[index + 1]?.focus();
		} else if (event.key === 'ArrowDown') {
			// A tab not loaded yet loads now; the focus stays until its videos are in.
			if (tab !== activeTab) {
				cancelFocusLoad();
				load(tab);
				return;
			}
			if (status === 'ready') {
				document.querySelector<HTMLElement>('.trending-page article.item-select')?.focus();
			}
		}
	}

	// Videos opened from Trending go to the watch history after 5 minutes of playback;
	// News, Karaoke and Sports ones never do.
	beforeNavigate(({ to }) => {
		const routeId = to?.route.id ?? '';
		const videoId = to?.params?.slug;
		if (videoId && (routeId.endsWith('/tv/[slug]') || routeId.endsWith('/watch/[slug]'))) {
			const neverInHistory =
				activeTab === 'news' || activeTab === 'karaoke' || activeTab === 'sports';
			delayHistoryFor(videoId, neverInHistory ? Infinity : 5 * 60);
			// Songs play without subtitles.
			if (activeTab === 'music' || activeTab === 'karaoke') captionsOffVideoIds.add(videoId);
			openedVideo = true;
		}
	});
</script>

<div class="trending-page">
	<nav class="trending-tabs" aria-label={$_('pages.trending')} bind:this={tabsElement}>
		{#each tabs as tab, index (tab.id)}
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
				onkeydown={(event) => handleTabKeyDown(event, index, tab.id)}
				data-tv-entry={activeTab === tab.id ? '' : undefined}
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
			<ItemsList {items} tvGrid onExitUp={focusSelectedTab} />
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
