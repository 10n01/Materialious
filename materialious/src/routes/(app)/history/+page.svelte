<script lang="ts">
	import ItemsList from '#lib/components/layout/ItemsList.svelte';
	import InfiniteLoading, { type InfiniteEvent } from 'svelte-infinite-loading';
	import { deleteWatchHistoryItem, getWatchHistory } from '#lib/api/index';
	import { pushBackHandler } from '#lib/backButton';
	import type { FeedItems } from '#lib/feed';
	import { _ } from '#lib/i18n/index';
	import { isAndroidTv } from '#lib/utils';
	import { onMount, tick } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { markHistoryVideo } from '#lib/player/historyQueue';
	import { backfillHistoryCards } from '#lib/historyBackfill';

	let { data } = $props();

	// Writing to the data prop doesn't re-render: keep the list in local state.
	// svelte-ignore state_referenced_locally
	let videos = $state(data.videos);

	// A video opened here gets the end screen on TV (countdown to a recommended video).
	beforeNavigate(({ to }) => {
		const videoId = to?.params?.slug;
		if (videoId && to?.route.id?.endsWith('/tv/[slug]')) markHistoryVideo(videoId);
	});

	let currentPage = 1;
	async function loadMore(event: InfiniteEvent) {
		currentPage++;

		const history = await getWatchHistory({ page: currentPage });
		if (history.length === 0) {
			event.detail.complete();
		} else {
			videos = [...videos, ...history];
			event.detail.loaded();
		}
	}

	// Video waiting for the user to confirm its removal (TV: hold OK on a card).
	let pendingDelete: { videoId: string; title: string } | undefined = $state(undefined);
	let deleteButton: HTMLButtonElement | undefined = $state();
	let cancelButton: HTMLButtonElement | undefined = $state();
	// The dialog opens while OK is still held: ignore OK until it has been released.
	let okReleased = false;

	async function openDelete(item: FeedItems[number]) {
		if (!('videoId' in item)) return;
		pendingDelete = { videoId: item.videoId, title: item.title };
		okReleased = false;
		await tick();
		deleteButton?.focus();
	}

	function focusCard(index: number) {
		const cards = document.querySelectorAll<HTMLElement>('article.item-select');
		(cards[index] ?? cards[cards.length - 1])?.focus();
	}

	async function closeDelete() {
		if (!pendingDelete) return;
		const index = videos.findIndex((video) => video.videoId === pendingDelete?.videoId);
		pendingDelete = undefined;
		await tick();
		focusCard(index);
	}

	async function confirmDelete() {
		if (!pendingDelete) return;
		const { videoId } = pendingDelete;
		const index = videos.findIndex((video) => video.videoId === videoId);
		await deleteWatchHistoryItem(videoId);
		videos = videos.filter((video) => video.videoId !== videoId);
		pendingDelete = undefined;
		await tick();
		// Keep the user in place: focus the card that took the deleted one's spot.
		focusCard(index);
	}

	function handleDialogKeyDown(event: KeyboardEvent) {
		event.stopPropagation();
		if (event.key === 'Enter' && (!okReleased || event.repeat)) {
			event.preventDefault();
			return;
		}
		if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
			event.preventDefault();
			(document.activeElement === deleteButton ? cancelButton : deleteButton)?.focus();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			closeDelete();
		}
	}

	function handleDialogKeyUp(event: KeyboardEvent) {
		event.stopPropagation();
		if (event.key === 'Enter') okReleased = true;
	}

	onMount(() =>
		pushBackHandler(() => {
			if (!pendingDelete) return false;
			closeDelete();
			return true;
		})
	);

	// Older entries lack the view count and publish date: fetched slowly while the page
	// is open (see historyBackfill), each card updated as its details come in.
	onMount(() =>
		backfillHistoryCards(videos, (videoId, details) => {
			videos = videos.map((video) => (video.videoId === videoId ? { ...video, ...details } : video));
		})
	);
</script>

<ItemsList
	items={videos}
	tvGrid
	onItemLongPress={isAndroidTv() ? openDelete : undefined}
	longPressHint={isAndroidTv() ? $_('tv.holdToDelete') : undefined}
/>
<InfiniteLoading on:infinite={loadMore} />

{#if pendingDelete}
	<div class="delete-overlay">
		<div
			class="delete-dialog"
			role="dialog"
			aria-modal="true"
			aria-label={$_('tv.removeFromHistory')}
			tabindex="-1"
			onkeydown={handleDialogKeyDown}
			onkeyup={handleDialogKeyUp}
		>
			<p class="delete-heading">{$_('tv.removeFromHistory')}</p>
			<p class="delete-video">{pendingDelete.title}</p>
			<nav class="delete-actions">
				<button bind:this={deleteButton} class="delete-confirm" onclick={confirmDelete}>
					<i>delete</i>
					<span>{$_('delete')}</span>
				</button>
				<button bind:this={cancelButton} class="delete-cancel" onclick={closeDelete}>{$_('cancel')}</button>
			</nav>
		</div>
	</div>
{/if}

<style>
	.delete-overlay {
		position: fixed;
		inset: 0;
		z-index: 1000;
		display: flex;
		align-items: center;
		justify-content: center;
		background: rgba(0, 0, 0, 0.6);
	}

	.delete-dialog {
		width: 20rem;
		padding: 1rem 1.25rem;
		border-radius: 1rem;
		background: var(--surface-container-high);
		box-shadow: 0 1rem 2.5rem rgba(0, 0, 0, 0.5);
	}

	.delete-heading {
		margin: 0;
		font-size: 0.95rem;
		font-weight: 600;
	}

	.delete-video {
		margin: 0.35rem 0 0.9rem 0;
		font-size: 0.7rem;
		line-height: 1.35;
		color: var(--on-surface-variant);
		display: -webkit-box;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.delete-actions {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
		margin: 0;
	}

	.delete-actions button {
		margin: 0;
		height: 2rem;
		padding: 0 0.9rem;
		font-size: 0.75rem;
		border-radius: 1rem;
	}

	.delete-actions button i {
		font-size: 1rem;
	}

	.delete-confirm {
		background: var(--error);
		color: var(--on-error);
	}

	.delete-cancel {
		background: var(--surface-container-highest);
		color: var(--on-surface);
	}

	.delete-actions button:focus {
		outline: 2px solid var(--primary);
		outline-offset: 2px;
	}
</style>
