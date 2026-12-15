import { _ } from '#lib/i18n/index';
import { get } from 'svelte/store';
import { isYTBackend } from './backend';
import { invidiousAuthStore } from './store';
import { isAndroidTv } from './utils';

export type Pages = { icon: string; href: string; name: string; requiresAuth: boolean }[];

// Must be a func do to how i18n is loaded
export function getPages(): Pages {
	let pages: Pages = [
		{
			icon: 'home',
			href: !isYTBackend() ? '/' : '/subscriptions',
			name: get(_)('pages.home'),
			requiresAuth: false
		},
		{
			// TV only: YouTube's regional charts and category lists (see routes/(app)/trending).
			icon: 'trending_up',
			href: '/trending',
			name: get(_)('pages.trending'),
			requiresAuth: false
		},
		{
			icon: 'subscriptions',
			href: '/subscriptions',
			name: get(_)('pages.subscriptions'),
			requiresAuth: true
		},
		{
			icon: 'video_library',
			href: '/playlists',
			name: get(_)('pages.playlists'),
			requiresAuth: true
		},
		{
			icon: 'history',
			href: '/history',
			name: get(_)('pages.history'),
			requiresAuth: false
		}
	];

	pages = pages.filter((page) => {
		if (page.href === '/trending' && !isAndroidTv()) return false;
		return !page.requiresAuth || (get(invidiousAuthStore) && !isYTBackend());
	});

	return pages;
}
