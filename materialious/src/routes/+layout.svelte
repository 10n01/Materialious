<script lang="ts">
	import {
		darkModeStore,
		interfaceAdvancedThemingStore,
		interfaceAmoledTheme,
		interfaceBorderRadiusStore,
		invidiousAuthStore,
		materialiousBackendStore,
		rawMasterKeyStore,
		themeColorStore
	} from '#lib/store';
	import { isAndroidTv } from '#lib/utils';
	import ui from 'beercss';
	import { App } from '@capacitor/app';
	import { addToast, toaster } from '#lib/components/Toast.svelte';
	import { _ } from '#lib/i18n/index';
	import { get } from 'svelte/store';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import '#lib/css/global.css';
	import 'beercss';
	import 'material-dynamic-colors';

	import {
		clearThemeColors,
		setAmoledTheme,
		setStatusBarColor,
		setTheme,
		setThemeColors
	} from '#lib/theme/index';

	import { pwaInfo } from 'virtual:pwa-info';
	import { onMount } from 'svelte';
	import { Capacitor } from '@capacitor/core';
	import colorTheme, { convertToHexColorCode } from '#lib/android/plugins/colorTheme';
	import { Browser } from '@capacitor/browser';
	import {
		bookmarkletLoadFromUrl,
		loadSettingsFromEnv,
		syncSettingsToBackend
	} from '#lib/externalSettings/index';
	import { configBackend } from '#lib/api/backend/index';
	import { runBackHandlers } from '#lib/backButton';
	import { configBackendCache } from '#lib/stores/backend';

	let { children } = $props();

	materialiousBackendStore.subscribe(async () => {
		let config;
		try {
			config = await configBackend();
		} catch {
			config = null;
		}
		if (!config) return;

		configBackendCache.set(config);
	});

	themeColorStore.subscribe(async (hex) => {
		if (!hex || Object.keys($interfaceAdvancedThemingStore).length > 0) return;
		await ui('theme', hex);
	});

	interfaceAdvancedThemingStore.subscribe(async (colors) => {
		if (Object.keys(colors).length === 0) {
			clearThemeColors();
		} else {
			setThemeColors(colors);
		}
		await setStatusBarColor();
	});

	interfaceBorderRadiusStore.subscribe((radius) => {
		document.documentElement.style.setProperty('--border-radius', `${radius}rem`);
	});

	interfaceAmoledTheme.subscribe(async () => {
		if (Object.keys($interfaceAdvancedThemingStore).length > 0) return;

		setAmoledTheme();
		await setStatusBarColor();
	});

	darkModeStore.subscribe(async () => {
		if (Object.keys($interfaceAdvancedThemingStore).length > 0) return;

		setTheme();
		setAmoledTheme();

		await setStatusBarColor();
	});

	// With nothing left to go back to, the first Back only warns; a second one within
	// EXIT_WINDOW_MS closes the app.
	const EXIT_WINDOW_MS = 2000;
	let exitArmedAt = 0;

	App.addListener('backButton', async (data) => {
		if (runBackHandlers()) return;
		if (data.canGoBack) {
			exitArmedAt = 0;
			window.history.back();
			return;
		}
		if (Date.now() - exitArmedAt < EXIT_WINDOW_MS) {
			toaster.removeToast('back-to-exit');
			await App.exitApp();
			return;
		}
		exitArmedAt = Date.now();
		toaster.removeToast('back-to-exit');
		addToast({
			id: 'back-to-exit',
			data: { text: get(_)('pressBackAgainToExit'), centered: true },
			closeDelay: EXIT_WINDOW_MS
		});
	});

	App.addListener('appUrlOpen', (data) => {
		const url = new URL(data.url);

		// Handle youtube deeplinks
		if (url.protocol !== 'materialious-auth:') {
			let videoId = url.searchParams.get('v');
			if (!videoId) {
				videoId = url.pathname.split('/')[1];
			}

			if (videoId === 'shorts') {
				videoId = url.pathname.split('/')[2];
			}

			if (!videoId) {
				return;
			}

			goto(resolve('/(app)/watch/[slug]', { slug: videoId }));
		} else {
			// Auth response handling for Mobile
			const username = url.searchParams.get('username');
			const token = url.searchParams.get('token');

			if (username && token) {
				invidiousAuthStore.set({
					username: username,
					token: token
				});
			}
		}
	});

	onMount(async () => {
		await ui();

		if (Capacitor.getPlatform() === 'android') {
			if (!$themeColorStore) {
				try {
					const colorPalette = await colorTheme.getColorPalette();
					const colorAsHex = convertToHexColorCode(colorPalette.primary);
					themeColorStore.set(colorAsHex);
					await ui('theme', colorAsHex);
				} catch {
					// Continue regardless of error
				}
			}

			document.addEventListener('click', async (event: MouseEvent) => {
				// Handles opening links in browser for android.
				const link = (event.target as HTMLElement).closest('a');

				if (link && link.href && link.href.startsWith('http') && link.target === '_blank') {
					event.preventDefault();
					await Browser.open({ url: link.href });
				}
			});
		}

		loadSettingsFromEnv();
		// Should always be loaded after env settings
		// So user preferences overwrite instance preferences.
		bookmarkletLoadFromUrl();

		setThemeColors($interfaceAdvancedThemingStore);
	});

	let syncToSettingsInitialized = false;
	rawMasterKeyStore.subscribe((value) => {
		if (value === undefined || syncToSettingsInitialized) return;
		syncToSettingsInitialized = true;
		syncSettingsToBackend();
	});

	let webManifestLink = $derived(pwaInfo ? pwaInfo.webManifest.linkTag : '');
</script>

<svelte:head>
	<!-- eslint-disable-next-line svelte/no-at-html-tags -->
	{@html webManifestLink}

	{#if isAndroidTv()}
		<style>
			not(.item-select):focus {
				outline: 2px solid var(--primary);
				box-shadow: none;
			}

			.item-select:focus {
				outline: none;
				box-shadow: none;
			}
		</style>
	{:else}
		<style>
			:focus {
				outline: none !important;
				box-shadow: none !important;
			}
		</style>
	{/if}
</svelte:head>

{@render children?.()}
