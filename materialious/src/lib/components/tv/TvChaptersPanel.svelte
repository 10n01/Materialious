<script lang="ts">
	import type { Timestamps } from '#lib/description';
	import { tick } from 'svelte';
	import { _ } from '#lib/i18n/index';

	// Chapters of the playing video, in the right panel in place of up next. OK jumps to one.
	let {
		chapters,
		currentTime,
		onSelect,
		onExit,
		onClose
	}: {
		chapters: Timestamps;
		currentTime: number;
		onSelect: (time: number) => void;
		onExit: (direction: 'left') => void;
		onClose: () => void;
	} = $props();

	let listElement: HTMLElement | undefined = $state();
	let closeButton: HTMLButtonElement | undefined = $state();

	// The chapter playing now: the last one starting at or before the current time.
	const currentIndex = $derived.by(() => {
		let index = -1;
		chapters.forEach((chapter, i) => {
			if (chapter.time <= currentTime + 0.5) index = i;
		});
		return index;
	});

	function items(): HTMLElement[] {
		return [...(listElement?.querySelectorAll<HTMLElement>('.tv-chapter-item') ?? [])];
	}

	function focusItem(item: HTMLElement | undefined) {
		if (!item) return;
		item.focus({ preventScroll: true });
		item.scrollIntoView({ block: 'center', behavior: 'smooth' });
	}

	/** Move focus into the list, on the chapter playing now (the close button when empty). */
	export function focus(): boolean {
		const all = items();
		if (all.length === 0) {
			closeButton?.focus();
			return !!closeButton;
		}
		focusItem(all[Math.max(currentIndex, 0)] ?? all[0]);
		return true;
	}

	// Close button (top right): Down goes to the list, Left back to the video.
	function handleCloseKeyDown(event: KeyboardEvent) {
		if (!event.key.startsWith('Arrow')) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'ArrowDown') focusItem(items()[0]);
		else if (event.key === 'ArrowLeft') onExit('left');
	}

	// Keep the chapter playing now in view when the list first appears.
	$effect(() => {
		if (!listElement || chapters.length === 0) return;
		tick().then(() => items()[Math.max(currentIndex, 0)]?.scrollIntoView({ block: 'center' }));
	});

	function handleKeyDown(event: KeyboardEvent) {
		const all = items();
		const index = all.indexOf(document.activeElement as HTMLElement);
		if (index === -1) return;
		switch (event.key) {
			case 'ArrowDown':
			case 'ArrowUp':
				event.preventDefault();
				event.stopPropagation();
				// Up from the first chapter goes to the close button.
				if (event.key === 'ArrowUp' && index === 0) closeButton?.focus();
				else focusItem(all[index + (event.key === 'ArrowDown' ? 1 : -1)]);
				break;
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

<section class="tv-chapters" aria-label={$_('tv.chapters')}>
	<div class="tv-chapters-header">
		<h6 class="tv-chapters-title">{$_('tv.chapters')}</h6>
		<button
			type="button"
			class="tv-chapters-close"
			bind:this={closeButton}
			tabindex="-1"
			onclick={onClose}
			onkeydown={handleCloseKeyDown}
			aria-label={$_('tv.closeChapters')}
		>
			<i>close</i>
		</button>
	</div>
	<div class="tv-chapters-list" bind:this={listElement} onkeydown={handleKeyDown} role="list">
		{#each chapters as chapter, index (`${index}:${chapter.time}`)}
			<button
				type="button"
				class="tv-chapter-item"
				class:current={index === currentIndex}
				tabindex="-1"
				role="listitem"
				onclick={() => onSelect(chapter.time)}
			>
				<span class="tv-chapter-time">
					{#if index === currentIndex}<i>equalizer</i>{:else}{chapter.timePretty}{/if}
				</span>
				<span class="tv-chapter-name">{chapter.title}</span>
			</button>
		{:else}
			<p class="tv-chapters-empty">{$_('tv.noChapters')}</p>
		{/each}
	</div>
</section>

<style>
	.tv-chapters {
		display: flex;
		flex-direction: column;
		min-height: 0;
		height: 100%;
	}

	.tv-chapters-header {
		display: flex;
		align-items: center;
		padding-right: 0.5rem;
	}

	.tv-chapters-close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.6rem;
		height: 1.6rem;
		min-width: 0;
		min-height: 0;
		block-size: 1.6rem;
		min-block-size: 0;
		min-inline-size: 0;
		margin: 0.25rem 0 0 auto;
		padding: 0;
		border: 2px solid transparent;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.1);
		color: #fff;
		box-sizing: border-box;
	}

	.tv-chapters-close i {
		font-size: 1rem;
	}

	.tv-chapters-close:focus {
		outline: none;
		border-color: var(--primary);
		background: rgba(255, 255, 255, 0.2);
	}

	.tv-chapters-title {
		flex: 1;
		margin: 0;
		padding: 0.75rem 0.75rem 0.5rem;
		font-size: 0.8rem;
		font-weight: 600;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: rgba(255, 255, 255, 0.7);
	}

	.tv-chapters-list {
		flex: 1;
		min-height: 0;
		overflow: hidden;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 0.25rem 0.5rem 0.75rem;
	}

	.tv-chapter-item {
		flex-shrink: 0;
		display: flex;
		align-items: flex-start;
		gap: 0.6rem;
		width: 100%;
		height: auto;
		margin: 0;
		padding: 0.45rem 0.5rem;
		border: 2px solid transparent;
		border-radius: 0.6rem;
		background: transparent;
		color: #fff;
		text-align: left;
		text-transform: none;
		cursor: pointer;
		transition: background-color 0.15s ease;
	}

	.tv-chapter-item.current {
		background: rgba(255, 255, 255, 0.08);
	}

	.tv-chapter-item:focus {
		outline: none;
		border-color: var(--primary);
		background: rgba(255, 255, 255, 0.16);
	}

	.tv-chapter-time {
		flex-shrink: 0;
		min-width: 2.6rem;
		font-size: 0.68rem;
		font-weight: 700;
		line-height: 1.5;
		font-variant-numeric: tabular-nums;
		color: rgba(255, 255, 255, 0.6);
	}

	.tv-chapter-time i {
		font-size: 0.95rem;
		color: var(--primary);
	}

	.tv-chapter-name {
		flex: 1;
		min-width: 0;
		font-size: 0.74rem;
		font-weight: 600;
		line-height: 1.4;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.tv-chapters-empty {
		margin: auto;
		color: rgba(255, 255, 255, 0.6);
		font-size: 0.85rem;
	}
</style>
