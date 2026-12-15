<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import ItemsList from '#lib/components/layout/ItemsList.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import Search from '#lib/components/Search.svelte';
	import { feedCacheStore, hideSearchStore, invidiousAuthStore } from '#lib/store';
	import { isAndroidTv } from '#lib/utils';
	import { onDestroy, onMount } from 'svelte';
	import { get } from 'svelte/store';

	let { data } = $props();

	onMount(() => {
		if (data.popularDisabled) {
			if (isAndroidTv()) {
				// Subscriptions need Invidious; search falls back to YouTube.js.
				if (get(invidiousAuthStore) && !data.invidiousUnavailable) {
					goto(resolve('/(app)/subscriptions'), { replace: true });
					return;
				}
				goto(resolve('/(app)/search'), { replace: true });
				return;
			}
			hideSearchStore.set(true);
		}
	});

	onDestroy(() => {
		hideSearchStore.set(false);
	});
</script>

{#if data.popularDisabled}
	<div class="center">
		<div class="space"></div>
		<Logo size="200px" />
		<h1>Materialious</h1>
		<Search />
	</div>
{:else}
	<div class:tv-home={isAndroidTv()}>
		<ItemsList items={$feedCacheStore.popular ?? []} />
	</div>
{/if}

<style>
	.center {
		height: 50%;
		display: flex;
		justify-content: center;
		align-items: center;
		flex-direction: column;
	}

	/* TV home: borderless cards, 4 columns x 2 rows filling exactly one screen. */
	:global(main:has(.tv-home)) {
		scroll-snap-type: y mandatory;
		scroll-padding-top: 8px;
	}

	.tv-home :global(.item-container) {
		padding: 0 0.9rem;
	}

	.tv-home :global(.grid) {
		row-gap: 0;
		column-gap: 1rem;
	}

	/* Each row is half the screen, so scrolling by row always shows two whole rows. */
	.tv-home :global(.grid > div) {
		height: calc((100vh - 16px) / 2);
		scroll-snap-align: start;
		display: flex;
		align-items: center;
	}

	.tv-home :global(article.item-select) {
		width: 100%;
		height: auto !important;
		background: transparent !important;
		border: none !important;
		box-shadow: none !important;
		outline: none !important;
		border-radius: 0;
		transform-origin: center top;
	}

	.tv-home :global(article.item-select-focused) {
		transform: scale(1.04);
	}

	.tv-home :global(.thumbnail),
	.tv-home :global(.thumbnail-image),
	.tv-home :global(.thumbnail img) {
		border-radius: 0.75rem;
	}

	.tv-home :global(.thumbnail) {
		display: block;
		outline: 2px solid transparent;
		outline-offset: 2px;
		transition: outline-color 0.15s ease;
	}

	.tv-home :global(article.item-select-focused .thumbnail) {
		outline-color: var(--primary);
		box-shadow: 0 0.5rem 1.25rem rgba(0, 0, 0, 0.45);
	}

	.tv-home :global(.thumbnail-corner) {
		font-size: 0.6rem !important;
		line-height: 1;
		padding: 0.15rem 0.3rem;
		border-radius: 0.35rem;
		margin: 0.35rem !important;
		background: rgba(0, 0, 0, 0.75) !important;
	}

	.tv-home :global(.thumbnail-details) {
		padding: 0.45rem 0.1rem 0 0.1rem !important;
		line-height: 1.3 !important;
	}

	.tv-home :global(.thumbnail-details .small-space) {
		display: none;
	}

	.tv-home :global(.tv-root .bold) {
		font-size: 0.8rem !important;
		font-weight: 600 !important;
		line-height: 1.3 !important;
	}

	.tv-home :global(article.item-select-focused .bold) {
		color: var(--primary) !important;
	}

	.tv-home :global(.tv-root .author-details) {
		margin-top: 0.2rem !important;
	}

	.tv-home :global(.tv-root .author-details a),
	.tv-home :global(.tv-root .author-details p),
	.tv-home :global(.tv-root .author-details span) {
		font-size: 0.66rem !important;
		line-height: 1.35 !important;
		color: var(--on-surface-variant) !important;
	}

	.tv-home :global(.tv-play i) {
		font-size: 1.4rem !important;
		padding: 0.55rem 0.6rem !important;
	}
</style>
