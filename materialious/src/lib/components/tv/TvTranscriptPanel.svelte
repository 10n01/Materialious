<script lang="ts">
	import { findActiveIndex, type TranscriptSentence } from '#lib/player/transcript';
	import { tick } from 'svelte';
	import { _ } from '#lib/i18n/index';

	let {
		sentences,
		status,
		errorText = '',
		showTimes = false,
		currentTime,
		onActivate,
		onFocusChange,
		onExit
	}: {
		sentences: TranscriptSentence[];
		status: 'idle' | 'loading' | 'ready' | 'empty' | 'error';
		errorText?: string;
		// Show the start time before each sentence.
		showTimes?: boolean;
		currentTime: number;
		// OK pressed in the transcript (switches its language).
		onActivate: () => void;
		onFocusChange: (focused: boolean) => void;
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
		const result: {
			id: number;
			sentences: { index: number; text: string; start: number }[];
		}[] = [];
		for (let index = firstSentenceOf(firstParagraph); index < sentences.length; index++) {
			const sentence = sentences[index];
			if (sentence.paragraph >= lastParagraph) break;
			let paragraph = result[result.length - 1];
			if (!paragraph || paragraph.id !== sentence.paragraph) {
				paragraph = { id: sentence.paragraph, sentences: [] };
				result.push(paragraph);
			}
			paragraph.sentences.push({ index, text: sentence.text, start: sentence.start });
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

	// 75 -> "1:15", 3675 -> "1:01:15".
	function formatTime(seconds: number): string {
		const total = Math.max(0, Math.floor(seconds));
		const hours = Math.floor(total / 3600);
		const minutes = Math.floor((total % 3600) / 60);
		const secs = String(total % 60).padStart(2, '0');
		return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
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

	/**
	 * Move focus into the transcript, on the sentence being spoken; while it is loading, on
	 * the panel itself. Returns false when there is no transcript.
	 */
	export function focus(): boolean {
		if (sentences.length > 0) {
			select(Math.max(activeIndex, 0));
			return true;
		}
		if ((status !== 'loading' && status !== 'error') || !scroller) return false;
		scroller.focus({ preventScroll: true });
		return true;
	}

	/** Keep focus on the panel itself while its sentences are replaced (language switch). */
	export function holdFocus() {
		selectedIndex = null;
		scroller?.focus({ preventScroll: true });
	}

	function handleKeyDown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			onActivate();
			return;
		}
		if (selectedIndex === null) {
			// Focus is on the panel itself while a transcript loads.
			if (event.key.startsWith('Arrow')) {
				event.preventDefault();
				event.stopPropagation();
				onExit(event.key === 'ArrowRight' ? 'right' : event.key === 'ArrowLeft' ? 'left' : 'up');
			}
			return;
		}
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
		}
	}

	function handleFocusOut(event: FocusEvent) {
		if (scroller?.contains(event.relatedTarget as Node | null)) return;
		selectedIndex = null;
		// A language switch removes the focused sentence (relatedTarget is null): the page
		// puts focus back once the new transcript renders, so stay "focused" until then.
		if (event.relatedTarget) onFocusChange(false);
	}
</script>

<div
	class="tv-transcript"
	bind:this={scroller}
	onkeydown={handleKeyDown}
	onfocusin={() => onFocusChange(true)}
	onfocusout={handleFocusOut}
	tabindex="-1"
	role="document"
>
	{#if status === 'loading' || status === 'idle'}
		<p class="tv-transcript-status"><i>hourglass_empty</i> {$_('tv.transcriptLoading')}</p>
	{:else if status === 'empty'}
		<p class="tv-transcript-status"><i>subtitles_off</i> {$_('tv.transcriptNone')}</p>
	{:else if status === 'error'}
		<p class="tv-transcript-status"><i>error</i> {errorText || $_('tv.transcriptFailed')}</p>
	{:else}
		{#each paragraphs as paragraph (paragraph.id)}
			<p class="tv-transcript-paragraph" class:lines={showTimes}>
				{#each paragraph.sentences as sentence (sentence.index)}
					<span
						class="tv-transcript-sentence"
						class:line={showTimes}
						class:past={sentence.index < activeIndex}
						class:active={sentence.index === activeIndex}
						data-index={sentence.index}
						tabindex="-1"
						>{#if showTimes}<span class="tv-transcript-time">{formatTime(sentence.start)}</span
							><span>{sentence.text}</span>{:else}{sentence.text}{/if}</span
					>{#if !showTimes}{' '}{/if}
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

	.tv-transcript:focus {
		outline: none;
	}

	.tv-transcript-sentence {
		padding: 0.1rem 0.15rem;
		border-radius: 0.3rem;
		-webkit-box-decoration-break: clone;
		box-decoration-break: clone;
		transition:
			color 0.25s ease,
			background-color 0.25s ease;
	}

	/* With times (Vietnamese): one sentence per line, the time in its own column so the
	   text lines up and wraps under itself. */
	.tv-transcript-paragraph.lines {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		margin-bottom: 0.8rem;
		/* 15% smaller than the running paragraphs (0.95rem), so more lines fit. */
		font-size: 0.81rem;
		line-height: 1.45;
	}

	.tv-transcript-sentence.line {
		display: grid;
		grid-template-columns: 3rem 1fr;
		align-items: baseline;
		padding: 0.2rem 0.4rem 0.2rem 0;
	}

	.tv-transcript-time {
		padding-right: 0.6rem;
		text-align: right;
		font-size: 0.62rem;
		font-variant-numeric: tabular-nums;
		color: color-mix(in srgb, var(--primary) 70%, #fff);
		opacity: 0.85;
	}

	.tv-transcript-sentence.past .tv-transcript-time {
		opacity: 0.5;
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
