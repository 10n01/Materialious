import { getPlaylist } from '#lib/api/index';
import { getBestThumbnail } from '#lib/images';

// Invidious' /api/v1/auth/playlists returns personal playlists with `videos: []`
// and no `playlistThumbnail`, so their cards have no cover. Resolve a cover from
// each playlist's first video instead, a few requests at a time, cached per session.

const MAX_CONCURRENT = 3;
const covers = new Map<string, Promise<string>>();
const queue: Array<() => void> = [];
let running = 0;

function runLimited<T>(task: () => Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const start = () => {
			running++;
			task()
				.then(resolve, reject)
				.finally(() => {
					running--;
					queue.shift()?.();
				});
		};
		if (running < MAX_CONCURRENT) start();
		else queue.push(start);
	});
}

export function getPlaylistCover(playlistId: string): Promise<string> {
	let cover = covers.get(playlistId);
	if (!cover) {
		cover = runLimited(async () => {
			const playlist = await getPlaylist(playlistId);
			const firstVideo = playlist.videos?.[0];
			return firstVideo ? getBestThumbnail(firstVideo.videoThumbnails) : '';
		}).catch(() => {
			// Allow a retry on the next visit instead of caching the failure.
			covers.delete(playlistId);
			return '';
		});
		covers.set(playlistId, cover);
	}
	return cover;
}

export function forgetPlaylistCover(playlistId: string) {
	covers.delete(playlistId);
}
