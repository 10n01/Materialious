<script lang="ts">
	import { findActiveIndex, type TranscriptSentence } from '#lib/player/transcript';
	import { tick } from 'svelte';

	let {
		sentences,
		status,
		currentTime,
		onSeek,
		onExit
	}: {
		sentences: TranscriptSentence[];
		status: 'idle' | 'loading' | 'ready' | 'empty' | 'error';
		currentTime: number;
		onSeek: (time: number) => void;
		onExit: (direction: 'up' | 'left' | 'right') => void;
	} = $props();

	// Only paragraphs near the centre are rendered: long videos have thousands of sentences.
	// The window moves in chunks so it is not rebuilt (and the scroll does not jump) often.
	const CHUNK = 10;

	let scroller: HTMLElement | undefined = $state();
	let selectedIndex: number | null = $state(null);

	const activeIndex = $derived(findActiveIndex(sentences, currentTime));
	const centerIndex = $derived(selectedIndex ?? Math.max(activeIndex, 0));
	const paragraphCount = $derived(
		sentences.length > 0 ? sentences[sentences.length - 1].paragraph + 1 : 0
	);
	const firstParagraph = $derived(
		Math.max(0, (Math.floor((sentences[centerIndex]?.paragraph ?? 0) / CHUNK) - 1) * CHUNK)
	);
	const lastParagraph = $derived(Math.min(paragraphCount, firstParagraph + CHUNK * 3));

	// Paragraphs in the window, each with its sentences and their global indices.
	const paragraphs = $derived.by(() => {
		const result: { id: number; sentences: { index: number; text: string }[] }[] = [];
		for (let index = firstSentenceOf(firstParagraph); index < sentences.length; index++) {
			const sentence = sentences[index];
			if (sentence.paragraph >= lastParagraph) break;
			let paragraph = result[result.length - 1];
			if (!paragraph || paragraph.id !== sentence.paragraph) {
				paragraph = { id: sentence.paragraph, sentences: [] };
				result.push(paragraph);
			}
			paragraph.sentences.push({ index, text: sentence.text });
		}
		return result;
	});

	function firstSentenceOf(paragraph: number): number {
		let low = 0;
		let high = sentences.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (sentences[mid].paragraph < paragraph) low = mid + 1;
			else high = mid;
		}
		return low;
	}

	function sentenceElement(index: number): HTMLElement | null {
		return scroller?.querySelector<HTMLElement>(`[data-index="${index}"]`) ?? null;
	}

	// Keep the sentence about a third of the way down, so what comes next is visible.
	function reveal(index: number, smooth: boolean) {
		const element = sentenceElement(index);
		if (!scroller || !element) return;
		// Measured from the rects: BeerCSS makes <p> positioned, so offsetTop is per paragraph.
		const offset = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
		const top = scroller.scrollTop + offset - scroller.clientHeight / 3;
		scroller.scrollTo({ top: Math.max(top, 0), behavior: smooth ? 'smooth' : 'auto' });
	}

	// Follow the spoken sentence while the user is not browsing the transcript.
	$effect(() => {
		const index = activeIndex;
		if (selectedIndex !== null || index < 0) return;
		tick().then(() => reveal(index, true));
	});

	async function select(index: number) {
		selectedIndex = Math.min(Math.max(index, 0), sentences.length - 1);
		await tick();
		sentenceElement(selectedIndex)?.focus({ preventScroll: true });
		reveal(selectedIndex, false);
	}

	/** Move focus into the transcript, on the sentence being spoken. Returns false when empty. */
	export function focus(): boolean {
		if (sentences.length === 0) return false;
		select(Math.max(activeIndex, 0));
		return true;
	}

	function handleKeyDown(event: KeyboardEvent) {
		if (selectedIndex === null) return;
		switch (event.key) {
			case 'ArrowDown':
				event.preventDefault();
				event.stopPropagation();
				if (selectedIndex < sentences.length - 1) select(selectedIndex + 1);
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
			case 'Enter':
				event.preventDefault();
				onSeek(sentences[selectedIndex].start);
				break;
		}
	}

	function handleFocusOut(event: FocusEvent) {
		if (scroller?.contains(event.relatedTarget as Node | null)) return;
		selectedIndex = null;
	}
</script>

<div
	class="tv-transcript"
	bind:this={scroller}
	onkeydown={handleKeyDown}
	onfocusout={handleFocusOut}
	role="document"
>
	{#if status === 'loading' || status === 'idle'}
		<p class="tv-transcript-status"><i>hourglass_empty</i> Đang tải transcript…</p>
	{:else if status === 'empty'}
		<p class="tv-transcript-status"><i>subtitles_off</i> Video này không có transcript</p>
	{:else if status === 'error'}
		<p class="tv-transcript-status"><i>error</i> Không tải được transcript</p>
	{:else}
		{#each paragraphs as paragraph (paragraph.id)}
			<p class="tv-transcript-paragraph">
				{#each paragraph.sentences as sentence (sentence.index)}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<span
						class="tv-transcript-sentence"
						class:past={sentence.index < activeIndex}
						class:active={sentence.index === activeIndex}
						data-index={sentence.index}
						tabindex="-1"
						role="button"
						onclick={() => onSeek(sentences[sentence.index].start)}>{sentence.text}</span
					>{' '}
				{/each}
			</p>
		{/each}
	{/if}
</div>

<style>
	.tv-transcript {
		position: relative;
		flex: 1;
		min-height: 0;
		overflow: hidden;
		padding: 0.25rem 0.6rem;
		-webkit-mask-image: linear-gradient(
			to bottom,
			transparent 0,
			#000 12%,
			#000 85%,
			transparent 100%
		);
		mask-image: linear-gradient(to bottom, transparent 0, #000 12%, #000 85%, transparent 100%);
	}

	.tv-transcript-paragraph {
		margin: 0 0 0.7rem;
		font-size: 0.95rem;
		line-height: 1.6;
		color: rgba(255, 255, 255, 0.78);
	}

	.tv-transcript-sentence {
		padding: 0.1rem 0.15rem;
		border-radius: 0.3rem;
		-webkit-box-decoration-break: clone;
		box-decoration-break: clone;
		cursor: pointer;
		transition:
			color 0.25s ease,
			background-color 0.25s ease;
	}

	.tv-transcript-sentence.past {
		color: rgba(255, 255, 255, 0.42);
	}

	.tv-transcript-sentence.active {
		color: #fff;
		background: color-mix(in srgb, var(--primary) 32%, transparent);
	}

	.tv-transcript-sentence:focus {
		outline: 2px solid var(--primary);
		outline-offset: 0;
		color: #fff;
		background: rgba(255, 255, 255, 0.16);
	}

	.tv-transcript-status {
		margin: 0;
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		color: rgba(255, 255, 255, 0.6);
		font-size: 0.9rem;
	}
</style>
