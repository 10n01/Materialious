// Lets a page claim the Android/TV Back button before the default behaviour
// (history.back() or exiting the app) in routes/+layout.svelte.
// A handler returns true when it handled the press. The most recently added
// handler runs first.

type BackHandler = () => boolean;

const handlers: BackHandler[] = [];

export function pushBackHandler(handler: BackHandler): () => void {
	handlers.push(handler);
	return () => {
		const index = handlers.lastIndexOf(handler);
		if (index !== -1) handlers.splice(index, 1);
	};
}

export function runBackHandlers(): boolean {
	for (let i = handlers.length - 1; i >= 0; i--) {
		if (handlers[i]()) return true;
	}
	return false;
}
