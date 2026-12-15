import { get } from 'svelte/store';
import type { CommentsOptions, SearchOptions } from './model';
import { engineFallbacksStore, playerYouTubeJsFallback } from '#lib/store';
import { isUnrestrictedPlatform } from '#lib/backend';

export function searchSetDefaults(options: SearchOptions) {
	if (typeof options.sort_by === 'undefined') {
		options.sort_by = 'relevance';
	}

	if (typeof options.type === 'undefined') {
		options.type = 'all';
	}

	if (typeof options.page === 'undefined') {
		options.page = '1';
	}
}

export function commentsSetDefaults(options: CommentsOptions) {
	if (typeof options.sort_by === 'undefined') {
		options.sort_by = 'top';
	}
}

export type EngineFallback =
	| 'ResolveUrl'
	| 'Video'
	| 'Comments'
	| 'Channel'
	| 'ChannelContent'
	| 'SearchSuggestions'
	| 'Search'
	| 'Playlist';

export function useEngineFallback(fallback: EngineFallback): boolean {
	return get(engineFallbacksStore).includes(fallback) && isUnrestrictedPlatform();
}

const INVIDIOUS_TIMEOUT_MS = 8000;

// Whether a failed Invidious request may be retried with YouTube.js directly.
export function canFallbackToYTjs(): boolean {
	return get(playerYouTubeJsFallback) && isUnrestrictedPlatform();
}

// Caps how long an Invidious request may take while a fallback is available.
export function withInvidiousTimeout(fetchOptions?: RequestInit): RequestInit | undefined {
	if (!canFallbackToYTjs()) return fetchOptions;
	const signals = [fetchOptions?.signal, AbortSignal.timeout(INVIDIOUS_TIMEOUT_MS)].filter(
		(signal): signal is AbortSignal => !!signal
	);
	return { ...fetchOptions, signal: AbortSignal.any(signals) };
}

// Tries Invidious first; on any failure (unreachable, timeout, error status) uses YouTube.js.
export async function withYTjsFallback<T>(
	invidious: (fetchOptions?: RequestInit) => Promise<T>,
	ytjs: () => Promise<T>,
	fetchOptions?: RequestInit
): Promise<T> {
	if (!canFallbackToYTjs()) return invidious(fetchOptions);
	try {
		return await invidious(withInvidiousTimeout(fetchOptions));
	} catch (error) {
		// The caller cancelled the request itself: don't start another one.
		if (fetchOptions?.signal?.aborted) throw error;
		console.warn('[Materialious] Invidious request failed, using YouTube.js', error);
		return ytjs();
	}
}
