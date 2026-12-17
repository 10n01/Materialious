import { getWatchDetails } from '#lib/watch';

// Not awaited: the page opens at once with the video's thumbnail while the
// details and the player load, instead of the previous page staying up.
export function load({ params, url }) {
	return { videoId: params.slug, details: getWatchDetails(params.slug, url) };
}
