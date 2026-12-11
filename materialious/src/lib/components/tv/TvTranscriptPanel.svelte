<script lang="ts">
	import { findActiveIndex, type TranscriptLine } from '#lib/player/transcript';
	import { tick } from 'svelte';

	let {
		lines,
		status,
		currentTime,
		onSeek,
		onExit
	}: {
		lines: TranscriptLine[];
		status: 'idle' | 'loading' | 'ready' | 'empty' | 'error';
		currentTime: number;
		onSeek: (time: number) => void;
		onExit: (direction: 'up' | 'left' | 'right') => void;
	} = $props();

	// Only lines near the centre are rendered: auto-generated transcripts have thousands.
	// The window moves in chunks so it is not rebuilt (and the scroll does not jump) on every line.
	const CHUNK = 20;

	let listElement: HTMLElement | undefined = $state();
	let selectedIndex: number | null = $state(null);

	const activeIndex = $derived(findActiveIndex(lines, currentTime));
	const centerIndex = $derived(selectedIndex ?? Math.max(activeIndex, 0));
	const windowStart = $derived(Math.max(0, (Math.floor(centerIndex / CHUNK) - 2) * CHUNK));
	const visibleLines = $derived(lines.slice(windowStart, windowStart + CHUNK * 5));

	function rowElement(index: number): HTMLElement | null {
		return listElement?.querySelector<HTMLElement>(`[data-index="${index}"]`) ?? null;
	}

	function centerRow(index: number, smooth: boolean) {
		const row = rowElement(index);
		if (!listElement || !row) return;
		const top = row.offsetTop - (listElement.clientHeight - row.offsetHeight) / 2;
		listElement.scrollTo({ top: Math.max(top, 0), behavior: smooth ? 'smooth' : 'auto' });
	}

	// Follow the spoken line while the user is not browsing the transcript.
	$effect(() => {
		const index = activeIndex;
		if (selectedIndex !== null || index < 0) return;
		tick().then(() => centerRow(index, true));
	});

	async function select(index: number) {
		selectedIndex = Math.min(Math.max(index, 0), lines.length - 1);
		await tick();
		const row = rowElement(selectedIndex);
		row?.focus({ preventScroll: true });
		centerRow(selectedIndex, false);
	}

	/** Move focus into the transcript, on the line being spoken. Returns false when empty. */
	export function focus(): boolean {
		if (lines.length === 0) return false;
		select(Math.max(activeIndex, 0));
		return true;
	}

	function handleKeyDown(event: KeyboardEvent) {
		if (selectedIndex === null) return;
		switch (event.key) {
			case 'ArrowDown':
				event.preventDefault();
				event.stopPropagation();
				if (selectedIndex < lines.length - 1) select(selectedIndex + 1);
				break;
			case 'ArrowUp':
				event.preventDefault();
				event.stopPropagation();
				if (selectedIndex > 0) select(selectedIndex - 1);
				else onExit('up');
				break;
			case 'ArrowLeft':
			case 'ArrowRight':
				event.preventDefault();
				event.stopPropagation();
				onExit(event.key === 'ArrowLeft' ? 'left' : 'right');
				break;
		}
	}

	function handleFocusOut(event: FocusEvent) {
		if (listElement?.contains(event.relatedTarget as Node | null)) return;
		selectedIndex = null;
	}
</script>

<div
	class="tv-transcript"
	bind:this={listElement}
	onkeydown={handleKeyDown}
	onfocusout={handleFocusOut}
	role="list"
>
	{#if status === 'loading' || status === 'idle'}
		<p class="tv-transcript-status"><i>hourglass_empty</i> Đang tải transcript…</p>
	{:else if status === 'empty'}
		<p class="tv-transcript-status"><i>subtitles_off</i> Video này không có transcript</p>
	{:else if status === 'error'}
		<p class="tv-transcript-status"><i>error</i> Không tải được transcript</p>
	{:else}
		{#each visibleLines as line, offset (windowStart + offset)}
			{@const index = windowStart + offset}
			<button
				type="button"
				class="tv-transcript-line"
				class:active={index === activeIndex}
				class:past={index < activeIndex}
				data-index={index}
				tabindex="-1"
				role="listitem"
				onclick={() => onSeek(line.start)}
			>
				{line.text}
			</button>
		{/each}
	{/if}
</div>

<style>
	.tv-transcript {
		position: relative;
		flex: 1;
		min-height: 0;
		overflow: hidden;
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		padding: 0.25rem 0;
		-webkit-mask-image: linear-gradient(
			to bottom,
			transparent 0,
			#000 22%,
			#000 78%,
			transparent 100%
		);
		mask-image: linear-gradient(
			to bottom,
			transparent 0,
			#000 22%,
			#000 78%,
			transparent 100%
		);
	}

	.tv-transcript-line {
		flex-shrink: 0;
		display: block;
		width: 100%;
		margin: 0;
		padding: 0.2rem 0.6rem;
		border: 2px solid transparent;
		border-radius: 0.5rem;
		background: transparent;
		color: rgba(255, 255, 255, 0.55);
		font-size: 0.95rem;
		font-weight: 500;
		line-height: 1.35;
		text-align: left;
		white-space: normal;
		height: auto;
		cursor: pointer;
		transition:
			color 0.2s ease,
			background-color 0.2s ease;
	}

	.tv-transcript-line.past {
		color: rgba(255, 255, 255, 0.4);
	}

	.tv-transcript-line.active {
		color: #fff;
		font-weight: 700;
		background: rgba(255, 255, 255, 0.08);
	}

	.tv-transcript-line:focus {
		outline: none;
		border-color: var(--primary);
		background: rgba(255, 255, 255, 0.14);
		color: #fff;
	}

	.tv-transcript-status {
		margin: auto;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		color: rgba(255, 255, 255, 0.6);
		font-size: 0.9rem;
	}
</style>
