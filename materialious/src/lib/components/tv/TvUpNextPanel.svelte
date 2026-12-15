<script lang="ts">
	import { getBestLandscapeThumbnail, imageHandleCors } from '#lib/images';
	import { videoLength } from '#lib/numbers';
	import type { Thumbnail } from '#lib/api/model';
	import { tick } from 'svelte';
	import { _ } from '#lib/i18n/index';

	interface UpNextVideo {
		videoId: string;
		title: string;
		author: string;
		lengthSeconds: number;
		videoThumbnails: Thumbnail[];
	}

	let {
		title,
		videos,
		currentVideoId,
		onSelect,
		onExit
	}: {
		title: string;
		videos: UpNextVideo[];
		currentVideoId: string;
		onSelect: (videoId: string) => void;
		onExit: (direction: 'left') => void;
	} = $props();

	let listElement: HTMLElement | undefined = $state();

	function items(): HTMLElement[] {
		return [...(listElement?.querySelectorAll<HTMLElement>('.tv-upnext-item') ?? [])];
	}

	function focusItem(item: HTMLElement | undefined) {
		if (!item) return;
		item.focus({ preventScroll: true });
		item.scrollIntoView({ block: 'center', behavior: 'smooth' });
	}

	/** Move focus into the list, on the playing video when it is listed. Returns false when empty. */
	export function focus(): boolean {
		const all = items();
		if (all.length === 0) return false;
		focusItem(all.find((item) => item.dataset.videoId === currentVideoId) ?? all[0]);
		return true;
	}

	// Keep the playing video in view when the list first appears.
	$effect(() => {
		const id = currentVideoId;
		if (!listElement || videos.length === 0) return;
		tick().then(() => {
			listElement
				?.querySelector<HTMLElement>(`[data-video-id="${id}"]`)
				?.scrollIntoView({ block: 'center' });
		});
	});

	function handleKeyDown(event: KeyboardEvent) {
		const all = items();
		const index = all.indexOf(document.activeElement as HTMLElement);
		if (index === -1) return;
		switch (event.key) {
			case 'ArrowDown':
			case 'ArrowUp': {
				event.preventDefault();
				event.stopPropagation();
				focusItem(all[index + (event.key === 'ArrowDown' ? 1 : -1)]);
				break;
			}
			case 'ArrowLeft':
				event.preventDefault();
				event.stopPropagation();
				onExit('left');
				break;
			case 'ArrowRight':
				event.preventDefault();
				event.stopPropagation();
				break;
		}
	}
</script>

<section class="tv-upnext" aria-label={title}>
	<h6 class="tv-upnext-title">{title}</h6>
	<div class="tv-upnext-list" bind:this={listElement} onkeydown={handleKeyDown} role="list">
		<!-- Keyed by position: playlists and recommendations can list a video twice. -->
		{#each videos as video, index (`${index}:${video.videoId}`)}
			{@const thumbnail = imageHandleCors(getBestLandscapeThumbnail(video.videoThumbnails))}
			<button
				type="button"
				class="tv-upnext-item"
				class:current={video.videoId === currentVideoId}
				data-video-id={video.videoId}
				tabindex="-1"
				role="listitem"
				onclick={() => onSelect(video.videoId)}
			>
				<div class="tv-upnext-thumb">
					{#if thumbnail}
						<img src={thumbnail} alt="" loading="lazy" />
					{/if}
					{#if video.videoId === currentVideoId}
						<span class="tv-upnext-playing"><i>equalizer</i></span>
					{:else if video.lengthSeconds}
						<span class="tv-upnext-length">{videoLength(video.lengthSeconds)}</span>
					{/if}
				</div>
				<div class="tv-upnext-info">
					<p class="tv-upnext-name">{video.title}</p>
					<p class="tv-upnext-author">{video.author}</p>
				</div>
			</button>
		{:else}
			<p class="tv-upnext-empty">{$_('tv.noVideos')}</p>
		{/each}
	</div>
</section>

<style>
	.tv-upnext {
		display: flex;
		flex-direction: column;
		min-height: 0;
		height: 100%;
	}

	.tv-upnext-title {
		margin: 0;
		padding: 0.75rem 0.75rem 0.5rem;
		font-size: 0.8rem;
		font-weight: 600;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: rgba(255, 255, 255, 0.7);
	}

	.tv-upnext-list {
		flex: 1;
		min-height: 0;
		overflow: hidden;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 0.25rem 0.5rem 0.75rem;
	}

	.tv-upnext-item {
		flex-shrink: 0;
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		width: 100%;
		height: auto;
		margin: 0;
		padding: 0.3rem;
		border: 2px solid transparent;
		border-radius: 0.6rem;
		background: transparent;
		color: #fff;
		text-align: left;
		cursor: pointer;
		transition: background-color 0.15s ease;
	}

	.tv-upnext-item.current {
		background: rgba(255, 255, 255, 0.08);
	}

	.tv-upnext-item:focus {
		outline: none;
		border-color: var(--primary);
		background: rgba(255, 255, 255, 0.16);
	}

	.tv-upnext-thumb {
		position: relative;
		flex-shrink: 0;
		width: 6.5rem;
		aspect-ratio: 16 / 9;
		border-radius: 0.4rem;
		overflow: hidden;
		background: #222;
	}

	.tv-upnext-thumb img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.tv-upnext-length,
	.tv-upnext-playing {
		position: absolute;
		right: 0.2rem;
		bottom: 0.2rem;
		padding: 0 0.3rem;
		border-radius: 0.25rem;
		background: rgba(0, 0, 0, 0.85);
		font-size: 0.65rem;
		font-weight: 600;
		line-height: 1.4;
	}

	.tv-upnext-playing {
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: 0;
		background: rgba(0, 0, 0, 0.55);
		color: var(--primary);
	}

	.tv-upnext-info {
		flex: 1;
		min-width: 0;
	}

	.tv-upnext-name {
		margin: 0;
		font-size: 0.74rem;
		font-weight: 600;
		line-height: 1.3;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.tv-upnext-author {
		margin: 0.15rem 0 0;
		font-size: 0.64rem;
		color: rgba(255, 255, 255, 0.6);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tv-upnext-empty {
		margin: auto;
		color: rgba(255, 255, 255, 0.6);
		font-size: 0.85rem;
	}
</style>
