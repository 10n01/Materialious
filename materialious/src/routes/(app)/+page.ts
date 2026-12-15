import { resolve } from '$app/paths';
import { getPopular } from '#lib/api/index';
import { canFallbackToYTjs, withInvidiousTimeout } from '#lib/api/misc';
import { HTTPError } from '#lib/api/invidious/request';
import { isYTBackend } from '#lib/backend';
import { feedCacheStore, invidiousInstanceStore } from '#lib/store';
import { error, redirect } from '@sveltejs/kit';
import { get } from 'svelte/store';

export async function load() {
	if (isYTBackend()) {
		throw redirect(302, resolve('/(app)/subscriptions'));
	}

	if (!get(invidiousInstanceStore)) {
		return {
			popularDisabled: true,
			invidiousUnavailable: false
		};
	}

	let popular = get(feedCacheStore).popular;
	let popularDisabled: boolean = false;

	if (!popular) {
		let errorObj: HTTPError | undefined;
		let failed = false;
		try {
			popular = await getPopular(withInvidiousTimeout());
		} catch (popularError) {
			failed = true;
			if (popularError instanceof HTTPError) errorObj = popularError;
		}

		// YouTube has no anonymous "popular" list: with Invidious down,
		// send the user to pages that can fall back to YouTube.js.
		if (failed && errorObj?.response.status !== 403 && canFallbackToYTjs()) {
			return { popularDisabled: true, invidiousUnavailable: true };
		}

		if (errorObj) {
			if (errorObj.response.status === 403) {
				popularDisabled = true;
			} else {
				throw error(500, errorObj.toString());
			}
		}

		feedCacheStore.set({ ...get(feedCacheStore), popular });
	} else {
		getPopular()
			.then((newPopular) => feedCacheStore.set({ ...get(feedCacheStore), popular: newPopular }))
			.catch(() => {
				// Keep showing the cached list.
			});
	}

	return {
		popularDisabled: popularDisabled,
		invidiousUnavailable: false
	};
}
