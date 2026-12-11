<script lang="ts">
	import { resolve } from '$app/paths';
	import { resolveWatchPath } from '#lib/paths';
	import { isAndroidTv, keyCodeMap, unsafeRandomItem } from '#lib/utils';
	import { getNextFocus } from '@bbc/tv-lrud-spatial';
	import { tick } from 'svelte';
	import { cleanNumber } from '#lib/numbers';
	import { playlistSettingsStore } from '#lib/store';
	import { _ } from '#lib/i18n/index';
	import ItemsList from '#lib/components/layout/ItemsList.svelte';
	import Share from '#lib/components/Share.svelte';
	import PlaylistManager from '#lib/components/PlaylistManager.svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import type { VideoWatchHistory } from '#lib/api/model';
	import { getWatchHistory } from '#lib/api/index';
	import PageLoading from '#lib/components/PageLoading.svelte';

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let { data = $bindable() }: { data: any } = $props();
	let loaded = $state(false);
	let playlist: any = $state(null);

	const slug = $derived(page.params.slug as string);

	const tv = isAndroidTv();
	let tvHeader: HTMLElement | undefined = $state();

	data.streamed.details?.then(async (result: any) => {
		playlist = result;
		loaded = true;

		// On TV, start on the Play button so OK plays the playlist straight away.
		if (tv) {
			await tick();
			focusTvHeader();
		}
	});

	function focusTvHeader() {
		tvHeader?.querySelector<HTMLElement>('button, a')?.focus();
	}

	function focusLeftNav(event: KeyboardEvent) {
		// No nav item is active on a single playlist page; land on "Playlists".
		const navItem =
			document.querySelector<HTMLElement>('#left-nav a.active') ??
			document.querySelector<HTMLElement>('#left-nav a[href$="/playlists"]');
		if (navItem) {
			event.preventDefault();
			navItem.focus();
		}
	}

	// The first-row video whose horizontal centre is closest to the focused button,
	// so Down lands on the video under it instead of always the first one.
	function videoBelow(from: HTMLElement): HTMLElement | undefined {
		const items = [...document.querySelectorAll<HTMLElement>('.grid article[tabindex="0"]')];
		if (items.length === 0) return undefined;

		const firstRowTop = items[0].getBoundingClientRect().top;
		const firstRow = items.filter(
			(item) => Math.abs(item.getBoundingClientRect().top - firstRowTop) < 4
		);

		const fromRect = from.getBoundingClientRect();
		const fromCentre = fromRect.left + fromRect.width / 2;
		const distance = (item: HTMLElement) => {
			const rect = item.getBoundingClientRect();
			return Math.abs(rect.left + rect.width / 2 - fromCentre);
		};

		return firstRow.reduce((best, item) => (distance(item) < distance(best) ? item : best));
	}

	// D-Pad inside the TV header: Left/Right between Play and Shuffle,
	// Down into the video grid, Left past the first button to the side navigation.
	function handleTvHeaderKeyDown(event: KeyboardEvent) {
		const keyCode = keyCodeMap[event.key];
		if (!keyCode || keyCode === 13 || !tvHeader) return;

		if (keyCode === 40) {
			const below = videoBelow(event.target as HTMLElement);
			if (below) {
				event.preventDefault();
				below.focus();
			}
			return;
		}

		const next = getNextFocus(event.target as Element, keyCode, tvHeader);
		if (next instanceof HTMLElement) {
			event.preventDefault();
			next.focus();
		} else if (keyCode === 37) {
			focusLeftNav(event);
		}
	}

	// ItemsList moves focus inside the grid and prevents default when it can.
	// Keys it could not use bubble here: Up from the top row returns to the header,
	// Left from the first column goes to the side navigation.
	function handleTvListKeyDown(event: KeyboardEvent) {
		if (event.defaultPrevented) return;
		if (event.key === 'ArrowUp') {
			event.preventDefault();
			focusTvHeader();
		} else if (event.key === 'ArrowLeft') {
			focusLeftNav(event);
		}
	}

	async function loadLastWatched() {
		const videoIds = playlist.videos.map((video: any) => video.videoId);

		let lastHistory: VideoWatchHistory[] = [];

		let page = 0;
		while (true) {
			const historyPage = await getWatchHistory({ page, videoIds });

			if (historyPage.length === 0 || page > 999) break;

			lastHistory = historyPage;

			page++;
		}

		if (lastHistory.length > 0) {
			goto(resolveWatchPath(lastHistory[0].videoId, playlist.info.playlistId));
		} else {
			goto(resolveWatchPath(playlist.videos[0].videoId, playlist.info.playlistId));
		}
	}
</script>

{#if !loaded}
	<PageLoading />
{:else if tv}
	<article
		class="border padding tv-playlist-header"
		bind:this={tvHeader}
		onkeydown={handleTvHeaderKeyDown}
	>
		<nav class="no-wrap">
			{#if playlist.videos.length > 0}
				<button onclick={loadLastWatched} class="tv-header-button">
					<i>play_arrow</i>
					<span>{$_('playlist.playVideos')}</span>
				</button>
				<a
					href={resolveWatchPath(
						unsafeRandomItem(playlist.videos).videoId,
						playlist.info.playlistId
					)}
					onclick={() =>
						playlistSettingsStore.set({
							[playlist.info.playlistId]: { shuffle: true, loop: false }
						})}
					class="button tv-header-button surface-container-highest"
				>
					<i>shuffle</i>
					<span>{$_('playlist.shuffleVideos')}</span>
				</a>
			{/if}
			<div class="max tv-header-text">
				<h5 class="no-margin">{playlist.info.title}</h5>
				<p class="no-margin">
					{cleanNumber(playlist.info.viewCount)}
					{$_('views')} • {playlist.info.videoCount}
					{$_('videos')}
				</p>
			</div>
		</nav>
	</article>

	<div class="space"></div>

	<div onkeydown={handleTvListKeyDown} role="presentation">
		<ItemsList items={playlist.videos} playlistId={playlist.info.playlistId} />
	</div>
{:else}
	<article class="border padding">
		{#if playlist.videos.length > 0}
			<nav>
				<button onclick={loadLastWatched} class="button circle extra no-margin">
					<i>play_arrow</i>
					<div class="tooltip bottom">
						{$_('playlist.playVideos')}
					</div>
				</button>

				<a
					href={resolveWatchPath(
						unsafeRandomItem(playlist.videos).videoId,
						playlist.info.playlistId
					)}
					onclick={() =>
						playlistSettingsStore.set({
							[playlist.info.playlistId]: { shuffle: true, loop: false }
						})}
					class="button circle extra no-margin surface-container-highest"
				>
					<i>shuffle</i>
					<div class="tooltip bottom">
						{$_('playlist.shuffleVideos')}
					</div>
				</a>
			</nav>
		{/if}
		<h3>{playlist.info.title}</h3>
		<p>
			{cleanNumber(playlist.info.viewCount)}
			{$_('views')} • {playlist.info.videoCount}
			{$_('videos')}
		</p>
		<div class="divider" style="margin-bottom: 1em;"></div>

		<article style="max-height: 200px;" class="scroll no-padding no-elevate no-round">
			<p style="white-space: pre-line;word-wrap: break-word;">{playlist.info.description}</p>
		</article>

		<div class="space"></div>

		{#if !isAndroidTv()}
			<nav class="right-align">
				{#if playlist.videos.length > 0}
					<PlaylistManager
						mode="clone"
						videoIds={playlist.videos.map((v: any) => v.videoId)}
						buttonIcon="content_copy"
						buttonText={$_('playlist.cloneToPlaylist')}
					/>
				{/if}
				<Share
					iconOnly={false}
					shares={[
						{
							type: 'materialious',
							path: resolve('/(app)/playlist/[slug]', { slug })
						},
						{
							type: 'invidious',
							path: `/playlist?list=${slug}`
						},
						{
							type: 'invidious redirect',
							path: `/playlist?list=${slug}`
						},
						{
							type: 'youtube',
							path: `/playlist?list=${slug}`
						}
					]}
				/>
			</nav>
		{/if}
	</article>

	<div class="space"></div>

	<ItemsList items={playlist.videos} playlistId={playlist.info.playlistId} />
{/if}

<style>
	.tv-playlist-header nav {
		gap: 1rem;
		align-items: center;
	}

	.tv-header-button {
		height: 3.25rem;
		padding: 0 1.5rem;
		font-size: 1.05rem;
		transition: transform 0.15s ease;
	}

	.tv-header-button:focus,
	.tv-header-button:focus-visible {
		outline: 3px solid var(--primary) !important;
		outline-offset: 3px;
		transform: scale(1.05);
	}

	.tv-header-text {
		margin-left: 0.5rem;
		min-width: 0;
	}

	.tv-header-text h5 {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
