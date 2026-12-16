// The video opened from History: when it ends, the TV player counts down to a
// recommended video and offers a replay.

let historyVideoId: string | undefined;

export function markHistoryVideo(videoId: string) {
	historyVideoId = videoId;
}

export function clearHistoryVideo() {
	historyVideoId = undefined;
}

export function isHistoryVideo(videoId: string): boolean {
	return historyVideoId === videoId;
}
