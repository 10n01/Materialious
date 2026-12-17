<script lang="ts">
	import ErrorMsg from '#lib/components/ErrorMsg.svelte';
	import TvWatch from '#lib/components/tv/TvWatch.svelte';

	let { data } = $props();

	// Shown while the details and the player load. maxresdefault is missing for
	// some videos; hqdefault always exists.
	let thumbnailFallback = $state(false);
	const thumbnail = $derived(
		`https://i.ytimg.com/vi/${encodeURIComponent(data.videoId)}/${thumbnailFallback ? 'hqdefault' : 'maxresdefault'}.jpg`
	);

	function errorMessage(error: unknown): string {
		const err = error as { body?: { message?: string }; message?: string } | undefined;
		return err?.body?.message ?? err?.message ?? String(error);
	}
</script>

{#await data.details}
	<div class="tv-watch-loading">
		<img
			src={thumbnail}
			alt=""
			onerror={() => {
				if (!thumbnailFallback) thumbnailFallback = true;
			}}
		/>
		<progress class="circle large"></progress>
	</div>
{:then details}
	<TvWatch data={details} />
{:catch error}
	<ErrorMsg message={errorMessage(error)} />
{/await}

<style>
	.tv-watch-loading {
		position: fixed;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 2rem;
		background: #000;
	}

	.tv-watch-loading img {
		width: min(60vw, 60rem);
		aspect-ratio: 16 / 9;
		object-fit: cover;
		border-radius: 1rem;
		opacity: 0.85;
	}
</style>
