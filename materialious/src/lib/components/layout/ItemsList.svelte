<script lang="ts">
	import { feedLastItemId, filterContentListStore } from '#lib/store';
	import ContentColumn from '#lib/components/layout/ContentColumn.svelte';
	import { onMount } from 'svelte';
	import Thumbnail from '#lib/components/thumbnail/VideoThumbnail.svelte';
	import { extractUniqueId, type FeedItems } from '#lib/feed';
	import { focusLeftNav, isAndroidTv, isMobile, keyCodeMap, timeout } from '#lib/utils';
	import ChannelThumbnail from '#lib/components/thumbnail/ChannelThumbnail.svelte';
	import PlaylistThumbnail from '#lib/components/thumbnail/PlaylistThumbnail.svelte';
	import HashtagThumbnail from '#lib/components/thumbnail/HashtagThumbnail.svelte';
	import NoResults from '#lib/components/NoResults.svelte';
	import { getNextFocus } from '@bbc/tv-lrud-spatial';
	import { isItemFiltered } from '#lib/filtering/index';

	type FeedItem = FeedItems[number];

	interface Props {
		items?: FeedItems;
		playlistId?: string;
		classes?: string;
		// TV only: borderless cards, 4 columns x 2 rows per screen.
		tvGrid?: boolean;
		// TV only: holding OK on a card calls this instead of opening it.
		onItemLongPress?: (item: FeedItem, uniqueItemId: string) => void;
		// Shown on the focused card when onItemLongPress is set.
		longPressHint?: string;
		// TV only: Up from the top row; returns true when it moved the focus.
		onExitUp?: () => boolean;
	}

	let {
		items = [],
		playlistId = '',
		classes = 'page right active',
		tvGrid = false,
		onItemLongPress,
		longPressHint,
		onExitUp
	}: Props = $props();

	const LONG_PRESS_MS = 700;

	let gridElement: HTMLElement;
	let focusedItemId: string | undefined = $state(undefined);
	let longPressTimer: ReturnType<typeof setTimeout> | undefined;

	const useTvGrid = $derived(tvGrid && isAndroidTv());

	function handleKeyDown(event: KeyboardEvent) {
		if (event.key === 'Enter' && focusedItemId) {
			event.preventDefault();
			if (!onItemLongPress) {
				handleItemSelect(event, focusedItemId);
				return;
			}
			// Held OK repeats keydown: only the first one starts the timer.
			if (event.repeat || longPressTimer) return;
			const itemId = focusedItemId;
			longPressTimer = setTimeout(() => {
				longPressTimer = undefined;
				const item = items.find((candidate) => extractUniqueId(candidate) === itemId);
				if (item) onItemLongPress(item, itemId);
			}, LONG_PRESS_MS);
			return;
		}

		const keyCode = keyCodeMap[event.key];
		if (!keyCode) return;

		const nextFocus = getNextFocus(event.target as Element, keyCode, gridElement);

		if (nextFocus) {
			event.preventDefault();
			nextFocus.focus();
			focusedItemId = nextFocus.id;
			return;
		}

		// Leaving the TV grid. Left from the first column goes to the menu, Up from the
		// top row to whatever sits above (e.g. Trending's tabs); otherwise the focus stays.
		// The WebView's own navigation used to take over here and pick whatever was
		// nearest: the Search link, the page itself, or nothing at all.
		if (!useTvGrid) return;
		event.preventDefault();
		if (event.key === 'ArrowLeft') focusLeftNav();
		else if (event.key === 'ArrowUp') onExitUp?.();
	}

	// TV: the card the menu's Right comes back to (see routes/(app)/+layout.svelte).
	let lastFocusedId: string | undefined = $state(undefined);
	const entryItemId = $derived.by(() => {
		if (!useTvGrid) return undefined;
		const visible = items.filter((item) => !isItemFiltered(item)).map(extractUniqueId);
		return lastFocusedId && visible.includes(lastFocusedId) ? lastFocusedId : visible[0];
	});

	function handleKeyUp(event: KeyboardEvent) {
		if (event.key !== 'Enter' || !onItemLongPress || !longPressTimer) return;
		// Released before the long press fired: a normal press opens the item.
		clearTimeout(longPressTimer);
		longPressTimer = undefined;
		if (focusedItemId) handleItemSelect(event, focusedItemId);
	}

	function goToItem(uniqueItemId: string) {
		const articleElement = document.getElementById(uniqueItemId);
		if (articleElement) {
			const clickable = articleElement.querySelector('a, button');
			if (clickable instanceof HTMLElement) {
				clickable.click();
			}
		}
	}

	function handleItemSelect(event: Event, uniqueItemId: string) {
		feedLastItemId.set(uniqueItemId);
		focusedItemId = uniqueItemId;

		if (event instanceof KeyboardEvent && event.key === 'Enter') goToItem(uniqueItemId);
	}

	onMount(async () => {
		if ($feedLastItemId) {
			const element = document.getElementById($feedLastItemId);

			if (element) {
				await timeout(100);

				element.scrollIntoView({
					behavior: 'instant',
					block: 'start',
					inline: 'nearest'
				});

				focusedItemId = $feedLastItemId;
				await timeout(0);
				// The card itself is focusable (tabindex 0) and shows the ring.
				element.focus();
			}

			feedLastItemId.set(undefined);
		}
	});
</script>

<div
	onkeydown={handleKeyDown}
	onkeyup={handleKeyUp}
	onfocusout={(event) => {
		// Focus left the list (e.g. to the menu or a dialog): drop the ring.
		if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
			focusedItemId = undefined;
		}
	}}
	class={classes}
	class:item-container={!isMobile() || isAndroidTv()}
	class:tv-grid={useTvGrid}
>
	{#if items.length === 0}
		<NoResults />
	{/if}
	<div class="grid" bind:this={gridElement} role="navigation" tabindex="-1">
		{#key $filterContentListStore?.length}
			{#each items as item, index (index)}
				{#if !isItemFiltered(item)}
					{@const uniqueItemId = extractUniqueId(item)}
					<ContentColumn>
						<article
							onclick={(event) => handleItemSelect(event, uniqueItemId)}
							onfocus={() => {
								focusedItemId = uniqueItemId;
								lastFocusedId = uniqueItemId;
							}}
							data-tv-entry={entryItemId === uniqueItemId ? '' : undefined}
							id={uniqueItemId}
							class="no-padding item-select border"
							class:item-select-focused={(!isMobile() || isAndroidTv()) &&
								focusedItemId === uniqueItemId}
							style="height: 100%;"
							tabindex="0"
						>
							{#if item.type === 'video' || item.type === 'shortVideo' || item.type === 'stream' || item.type === 'historyVideo'}
								{#key item.videoId}
									<Thumbnail video={item} {playlistId} />
								{/key}
							{:else if item.type === 'channel'}
								<ChannelThumbnail channel={item} />
							{:else if item.type === 'playlist'}
								<PlaylistThumbnail playlist={item} />
							{:else if item.type === 'hashtag'}
								<HashtagThumbnail hashtag={item} />
							{/if}
							{#if longPressHint && focusedItemId === uniqueItemId}
								<div class="long-press-hint">{longPressHint}</div>
							{/if}
						</article>
					</ContentColumn>
				{/if}
			{/each}
		{/key}
	</div>
</div>

<style>
	.item-container {
		padding: 0 1em;
	}

	.item-select {
		transition:
			transform 0.15s ease,
			box-shadow 0.15s ease;
	}

	.item-select-focused {
		transform: scale(1.05);
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
		z-index: 10;
		position: relative;
		outline: 1px solid var(--primary) !important;
	}

	.grid:focus {
		outline: none !important;
		box-shadow: none !important;
	}

	.long-press-hint {
		position: absolute;
		top: 0.35rem;
		left: 0.35rem;
		z-index: 4;
		padding: 0.15rem 0.4rem;
		border-radius: 0.35rem;
		background: rgba(0, 0, 0, 0.75);
		color: white;
		font-size: 0.55rem;
		line-height: 1.2;
		pointer-events: none;
	}

	/* TV grid: borderless cards, 4 columns x 2 rows filling exactly one screen. */
	/* --tv-grid-offset: height of a sticky header above the grid (e.g. tabs). */
	:global(main:has(.tv-grid)) {
		scroll-snap-type: y mandatory;
		scroll-padding-top: calc(8px + var(--tv-grid-offset, 0px));
	}

	.tv-grid.item-container {
		padding: 0 0.9rem;
	}

	.tv-grid .grid {
		row-gap: 0;
		column-gap: 1rem;
	}

	/* Each row is half the screen, so scrolling by row always shows two whole rows. */
	.tv-grid .grid > :global(div) {
		height: calc((100vh - 16px - var(--tv-grid-offset, 0px)) / 2);
		scroll-snap-align: start;
		display: flex;
		align-items: center;
	}

	.tv-grid .item-select {
		width: 100%;
		height: auto !important;
		background: transparent !important;
		border: none !important;
		box-shadow: none !important;
		outline: none !important;
		/* Thumbnail fills the card's top, left and right edges. */
		padding: 0 0 0.5rem 0 !important;
		border-radius: 0.9rem !important;
		transform-origin: center top;
		transition:
			background-color 0.15s ease,
			transform 0.15s ease,
			box-shadow 0.15s ease !important;
	}

	/* Focus = the whole card lifts onto a tinted surface. */
	.tv-grid .item-select.item-select-focused {
		background: var(--surface-container-highest) !important;
		box-shadow: 0 0.5rem 1.25rem rgba(0, 0, 0, 0.35) !important;
		transform: scale(1.03);
	}

	.tv-grid :global(.thumbnail),
	.tv-grid :global(.thumbnail-image),
	.tv-grid :global(.thumbnail img) {
		border-radius: 0.9rem;
	}

	.tv-grid :global(.thumbnail) {
		display: block;
		outline: none !important;
	}

	/* Focused: the thumbnail joins the card's tinted body below it. */
	.tv-grid .item-select-focused :global(.thumbnail),
	.tv-grid .item-select-focused :global(.thumbnail-image),
	.tv-grid .item-select-focused :global(.thumbnail img) {
		border-bottom-left-radius: 0;
		border-bottom-right-radius: 0;
	}

	.tv-grid :global(.thumbnail-corner) {
		font-size: 0.6rem !important;
		line-height: 1;
		padding: 0.15rem 0.3rem;
		border-radius: 0.35rem;
		margin: 0.35rem !important;
		background: rgba(0, 0, 0, 0.75) !important;
	}

	.tv-grid :global(.thumbnail-details) {
		padding: 0.45rem 0.55rem 0 0.55rem !important;
		line-height: 1.3 !important;
	}

	.tv-grid :global(.thumbnail-details .small-space) {
		display: none;
	}

	.tv-grid :global(.tv-root .bold) {
		font-size: 0.8rem !important;
		font-weight: 600 !important;
		line-height: 1.3 !important;
	}

	.tv-grid .item-select-focused :global(.bold) {
		color: var(--on-surface) !important;
	}

	.tv-grid :global(.tv-root .author-details) {
		margin-top: 0.2rem !important;
	}

	.tv-grid :global(.tv-root .author-details a),
	.tv-grid :global(.tv-root .author-details p),
	.tv-grid :global(.tv-root .author-details span) {
		font-size: 0.66rem !important;
		line-height: 1.35 !important;
		color: var(--on-surface-variant) !important;
	}

	.tv-grid :global(.tv-play i) {
		font-size: 1.4rem !important;
		padding: 0.55rem 0.6rem !important;
	}
</style>
