import { get } from 'svelte/store';
import type { Image } from './api/model';
import { invidiousInstanceStore } from './store';
import { isYTBackend } from './backend';
import { Capacitor } from '@capacitor/core';
import { corsProxyUrl } from './fetchProxy';

export class ImageCache {
	private cache = new Map<string, HTMLImageElement>();

	load(src: string): Promise<HTMLImageElement> {
		if (this.cache.has(src)) {
			return Promise.resolve(this.cache.get(src)!);
		}

		return new Promise((resolve, reject) => {
			const img = new Image();
			img.onload = () => {
				this.cache.set(src, img);
				resolve(img);
			};
			img.onerror = reject;
			img.src = src;
		});
	}

	clear() {
		this.cache.clear();
	}
}

export function getRelativeThumbnail(url: string): string {
	if (!url) return '';
	if (url.startsWith('/') || !url.includes('://')) {
		const instance = get(invidiousInstanceStore);
		if (instance) {
			return new URL(url, instance).href;
		}
	}
	return url;
}

export function getBestThumbnail(
	images: Image[] | null,
	maxWidthDimension: number = 480,
	maxHeightDimension = 360
): string {
	if (images && images.length > 0) {
		const imagesFiltered = images.filter(
			(image) => image.width < maxWidthDimension && image.height < maxHeightDimension
		);

		if (imagesFiltered.length === 0) {
			return getRelativeThumbnail(images[0].url);
		}

		imagesFiltered.sort((a, b) => {
			return b.width * b.height - a.width * a.height;
		});

		return getRelativeThumbnail(imagesFiltered[0].url);
	} else {
		return '';
	}
}

/**
 * A saved thumbnail (watch history) points at the Invidious instance it was
 * watched through ("http://instance/vi/<id>/mqdefault.jpg"), which fails while
 * that instance is down. The same image comes straight from YouTube.
 */
export function youtubeThumbnail(url: string): string {
	const match = url.match(/\/vi\/([\w-]{11})\/([\w.]+\.(?:jpg|webp))(?:\?.*)?$/);
	if (!match) return url;
	try {
		if (new URL(url).host === 'i.ytimg.com') return url;
	} catch {
		// Relative URL: still an instance path.
	}
	return `https://i.ytimg.com/vi/${match[1]}/${match[2]}`;
}

export function getBestLandscapeThumbnail(images: Image[] | null): string {
	if (!images || images.length === 0) return '';

	const landscape = images.filter(
		(image) =>
			image.width > 0 && image.height > 0 && Math.abs(image.width / image.height - 16 / 9) < 0.15
	);

	if (landscape.length === 0) return getBestThumbnail(images, 500, 500);

	landscape.sort((a, b) => b.width * b.height - a.width * a.height);
	return getRelativeThumbnail(landscape[0].url);
}

export function proxyGoogleImage(source: string): string {
	if (source.startsWith('//')) source = `https:${source}`;

	if (isYTBackend()) return source;

	let path: string | undefined;
	try {
		path = new URL(source).pathname;
	} catch {
		// Continue regardless of error
	}

	if (typeof path === 'undefined') return '';

	return `${get(invidiousInstanceStore)}/ggpht${path}`;
}

export function imageHandleCors(source: string): string {
	if (!source) return '';
	let url = source;
	if (url.startsWith('/')) {
		const instance = get(invidiousInstanceStore);
		if (instance) {
			url = `${instance}${url}`;
		}
	}
	if (Capacitor.getPlatform() === 'android') {
		return corsProxyUrl + url;
	}

	return url;
}
