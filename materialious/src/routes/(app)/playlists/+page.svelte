<script lang="ts">
	import {
		deletePersonalPlaylist,
		getPersonalPlaylists,
		postPersonalPlaylist
	} from '#lib/api/index';
	import ContentColumn from '#lib/components/layout/ContentColumn.svelte';
	import PlaylistThumbnail from '#lib/components/thumbnail/PlaylistThumbnail.svelte';
	import ui from 'beercss';
	import { _ } from '#lib/i18n/index';
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { getNextFocus } from '@bbc/tv-lrud-spatial';
	import { isAndroidTv, keyCodeMap } from '#lib/utils';
	import { imageHandleCors } from '#lib/images';
	import { letterCase } from '#lib/letterCasing';
	import { forgetPlaylistCover, getPlaylistCover } from '#lib/playlistCovers';

	let { data } = $props();

	let playlists = $state(data);

	const tv = isAndroidTv();
	let covers: Record<string, string> = $state({});
	let tvGrid: HTMLElement | undefined = $state();

	function loadCovers() {
		for (const playlist of playlists.playlists) {
			if (covers[playlist.playlistId] || playlist.playlistThumbnail || playlist.videos?.length)
				continue;
			getPlaylistCover(playlist.playlistId).then((cover) => {
				if (cover) covers[playlist.playlistId] = cover;
			});
		}
	}

	onMount(async () => {
		loadCovers();

		if (tv) {
			await tick();
			tvGrid?.querySelector<HTMLElement>('.tv-playlist-card')?.focus();
		}
	});

	// D-Pad navigation between playlist cards. Left from the first column goes
	// back to the side navigation, like the rest of the TV interface.
	function handleTvKeyDown(event: KeyboardEvent) {
		const keyCode = keyCodeMap[event.key];
		if (!keyCode || keyCode === 13 || !tvGrid) return;

		const next = getNextFocus(event.target as Element, keyCode, tvGrid);
		if (next instanceof HTMLElement) {
			event.preventDefault();
			next.focus();
			next.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			return;
		}

		if (keyCode === 37) {
			const navItem =
				document.querySelector<HTMLElement>('#left-nav a.active') ??
				document.querySelector<HTMLElement>('#left-nav a[href]:not([tabindex="-1"])');
			if (navItem) {
				event.preventDefault();
				navItem.focus();
			}
		}
	}

	let playlistPrivacy: 'public' | 'private' | 'unlisted' = 'public';
	let playlistTitle: string = $state('');

	function onPrivacyChange(event: Event) {
		if (!event.currentTarget) return;
		playlistPrivacy = (event.currentTarget as HTMLInputElement).value as
			'public' | 'private' | 'unlisted';
	}

	async function removePlaylistItem(playlistId: string) {
		await deletePersonalPlaylist(playlistId);
		forgetPlaylistCover(playlistId);
		playlists.playlists = playlists.playlists.filter((item) => {
			if (item.playlistId !== playlistId) {
				return item;
			}
		});
	}

	async function createPlaylist() {
		await postPersonalPlaylist(playlistTitle, playlistPrivacy);
		await ui('#create-playlist');
		playlists.playlists = await getPersonalPlaylists();
		loadCovers();
	}
</script>

{#if tv}
	<div class="page right active tv-playlists">
		{#if playlists.playlists.length === 0}
			<nav class="center-align padding">
				<h6>{$_('player.noPlaylists')}</h6>
			</nav>
		{/if}
		<div class="grid" bind:this={tvGrid} onkeydown={handleTvKeyDown} role="navigation">
			{#each playlists.playlists as playlist (playlist.playlistId)}
				{@const cover = playlist.playlistThumbnail || covers[playlist.playlistId]}
				<ContentColumn>
					<a
						class="tv-playlist-card"
						href={resolve('/(app)/playlist/[slug]', { slug: playlist.playlistId })}
					>
						<div class="tv-cover">
							{#if cover}
								<img src={imageHandleCors(cover)} alt="" loading="lazy" />
							{:else}
								<div class="tv-cover-placeholder"><i>playlist_play</i></div>
							{/if}
							<span class="tv-count">
								<i>playlist_play</i>
								{playlist.videoCount}
								{$_('videos')}
							</span>
						</div>
						<div class="tv-title">{letterCase(playlist.title)}</div>
					</a>
				</ContentColumn>
			{/each}
		</div>
	</div>
{:else}
	<div class="page right active">
		<div class="space"></div>
		<div class="grid">
			{#each playlists.playlists as playlist (playlist.playlistId)}
				<ContentColumn>
					<article class="no-padding" style="height: 100%;">
						{#key playlist.playlistId}
							<PlaylistThumbnail {playlist} cover={covers[playlist.playlistId]} />
						{/key}

						<nav class="right-align padding">
							<button
								onclick={async () => await removePlaylistItem(playlist.playlistId)}
								class="tertiary"
							>
								<i>delete</i>
							</button>
						</nav>
					</article>
				</ContentColumn>
			{/each}
			<ContentColumn>
				<article style="height: 100%;display: flex;align-items: center;justify-content: center;">
					<button onclick={() => ui('#create-playlist')} class="extra">
						<i>add_circle</i>
						<span>{$_('playlist.createPlaylist')}</span>
					</button>
				</article>
			</ContentColumn>
		</div>
	</div>
{/if}

<dialog id="create-playlist">
	<form
		onsubmit={async (event: Event) => {
			event.preventDefault();
			await createPlaylist();
		}}
	>
		<div class="field label border">
			<input bind:value={playlistTitle} required name="title" type="text" />
			<label for="title">{$_('title')}</label>
		</div>
		<div class="field middle-align">
			<nav>
				<label class="radio">
					<input checked onchange={onPrivacyChange} value="public" type="radio" name="privacy" />
					<span>{$_('playlist.public')}</span>
				</label>
				<label class="radio">
					<input onchange={onPrivacyChange} type="radio" value="unlisted" name="privacy" />
					<span>{$_('playlist.unlisted')}</span>
				</label>
				<label class="radio">
					<input onchange={onPrivacyChange} type="radio" value="private" name="privacy" />
					<span>{$_('playlist.private')}</span>
				</label>
			</nav>
		</div>
		<nav class="right-align">
			<button type="button" onclick={() => ui('#create-playlist')}>{$_('cancel')}</button>
			<button type="submit">{$_('create')}</button>
		</nav>
	</form>
</dialog>

<style>
	.tv-playlists {
		padding: 1rem 1.5rem;
	}

	.tv-playlist-card {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0.5rem;
		border-radius: 1rem;
		outline: 3px solid transparent;
		transition:
			transform 0.15s ease,
			outline-color 0.15s ease,
			background-color 0.15s ease;
	}

	.tv-playlist-card:focus,
	.tv-playlist-card:focus-visible {
		outline: 3px solid var(--primary) !important;
		background-color: var(--surface-container-high);
		transform: scale(1.04);
		z-index: 2;
	}

	.tv-cover {
		position: relative;
		aspect-ratio: 16 / 9;
		width: 100%;
		border-radius: 0.75rem;
		overflow: hidden;
		background-color: var(--surface-container-highest);
	}

	.tv-cover img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.tv-cover-placeholder {
		width: 100%;
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		background: linear-gradient(135deg, var(--primary-container), var(--secondary-container));
	}

	.tv-cover-placeholder i {
		font-size: 3.5rem;
		opacity: 0.7;
	}

	.tv-count {
		position: absolute;
		right: 0.35rem;
		bottom: 0.35rem;
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		padding: 0.05rem 0.4rem;
		border-radius: 0.35rem;
		background: rgba(0, 0, 0, 0.75);
		color: #fff;
		font-size: 0.7rem;
		line-height: 1.5;
	}

	.tv-count i {
		font-size: 0.85rem;
	}

	.tv-title {
		font-size: 0.95rem;
		font-weight: 600;
		line-height: 1.35;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		min-height: 2.7em;
		/* Room for glyph overhang: overflow: hidden clipped the first letter. */
		padding: 0 0.2rem;
	}
</style>
