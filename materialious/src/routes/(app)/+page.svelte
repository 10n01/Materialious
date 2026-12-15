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
	<ItemsList items={$feedCacheStore.popular ?? []} tvGrid />
{/if}

<style>
	.center {
		height: 50%;
		display: flex;
		justify-content: center;
		align-items: center;
		flex-direction: column;
	}
</style>
