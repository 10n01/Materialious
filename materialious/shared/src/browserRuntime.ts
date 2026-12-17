// BotGuard runtime built on a JSDOM-like document. Deliberately does not import
// jsdom: the web server and Electron use jsdom 30, while Android's on-device
// Node.js 18 runtime uses jsdom 26 and loads this compiled file directly.

import {
	createWebPoSession,
	fetchInnerTubeChallenge,
	mintPoToken,
	mintWithSession,
	PoTokenError,
	withBotGuardLock,
	type PoTokenMintDiagnostics,
	type WebPoSession
} from './poToken.js';

/** The parts of a JSDOM instance the runtime needs. */
export interface BrowserDom {
	window: {
		document: unknown;
		location: unknown;
		origin: string;
		navigator: { userAgent: string };
		yt?: unknown;
		close(): void;
	};
}

export interface BrowserMintDiagnostics extends PoTokenMintDiagnostics {
	runtime: string;
	userAgent: string;
	challengeMs?: number;
	interpreterCached?: boolean;
	/** Whether the token came from a kept integrity token (reuseIntegrityToken). */
	integrityTokenReused?: boolean;
}

export interface BrowserMintOptions {
	/** Creates a fresh document at https://www.youtube.com/ presenting `userAgent`. */
	createDom: () => BrowserDom;
	userAgent: string;
	/** Name used in diagnostics, e.g. "jsdom" or "android-node". */
	runtime: string;
	requestKey: string;
	contentBinding: string;
	forceRefresh?: boolean;
	fetchFn?: typeof fetch;
	/**
	 * Keep the attested BotGuard VM and its integrity token (valid for hours)
	 * and mint every later token from it, as YouTube's own web player does,
	 * instead of running a new challenge per token. The document's browser
	 * globals then stay installed while the session lives, so only use this in
	 * a process dedicated to minting. `forceRefresh` drops the kept session.
	 */
	reuseIntegrityToken?: boolean;
}

// Browser globals the interpreter reads from `globalThis`.
const BROWSER_GLOBALS = ['window', 'document', 'location', 'origin', 'navigator', 'yt'] as const;

/**
 * Points the process-wide browser globals at `dom` and returns a function
 * that restores whatever was there before.
 *
 * `navigator` must always be replaced: Node.js 21+ (and Electron's main
 * process) define their own `navigator` whose user agent is "Node.js/<ver>".
 * BotGuard fingerprints that, and YouTube then leaves the token pending
 * (stream protection status 2) and rejects it (status 3) about a minute into
 * SABR playback.
 */
export function installBrowserGlobals(dom: BrowserDom): () => void {
	const saved = new Map<string, PropertyDescriptor | undefined>();
	for (const name of BROWSER_GLOBALS) {
		saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
	}

	const values: Record<(typeof BROWSER_GLOBALS)[number], unknown> = {
		window: dom.window,
		document: dom.window.document,
		location: dom.window.location,
		origin: dom.window.origin,
		navigator: dom.window.navigator,
		yt: dom.window.yt
	};

	for (const name of BROWSER_GLOBALS) {
		Object.defineProperty(globalThis, name, {
			value: values[name],
			configurable: true,
			enumerable: true,
			writable: true
		});
	}

	return () => {
		for (const [name, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
	};
}

/** Throws if the globals BotGuard will read are not the given document's. */
export function assertBrowserRuntime(dom: BrowserDom, userAgent: string): void {
	const g = globalThis as unknown as Record<string, unknown>;
	const problems: string[] = [];
	if (g.window !== dom.window) problems.push('window');
	if (g.document !== dom.window.document) problems.push('document');
	if (g.navigator !== dom.window.navigator) problems.push('navigator');
	if ((g.navigator as { userAgent?: string } | undefined)?.userAgent !== userAgent)
		problems.push('userAgent');
	if (problems.length) {
		throw new PoTokenError('runtime', `Browser globals are inconsistent: ${problems.join(', ')}`);
	}
}

/**
 * Mints a WebPO token in a fresh document. The interpreter runs against
 * process-wide browser globals (including the per-challenge `yt.config_`),
 * so the whole mint holds the BotGuard lock.
 */
export function mintPoTokenInDom(options: BrowserMintOptions): Promise<string> {
	return withBotGuardLock(() =>
		options.reuseIntegrityToken ? runReusedMint(options) : runMint(options)
	);
}

interface KeptSession {
	dom: BrowserDom;
	session: WebPoSession;
	restoreGlobals: () => void;
	requestKey: string;
	userAgent: string;
	expiresAt: number;
}

let keptSession: KeptSession | undefined;

async function dropKeptSession(): Promise<void> {
	const kept = keptSession;
	keptSession = undefined;
	if (!kept) return;
	await kept.session.shutdown();
	kept.dom.window.close();
	kept.restoreGlobals();
}

async function createKeptSession(
	{ createDom, userAgent, requestKey, forceRefresh = false, fetchFn = fetch }: BrowserMintOptions,
	diagnostics: BrowserMintDiagnostics,
	startedAt: number
): Promise<KeptSession> {
	const dom = createDom();
	let restoreGlobals: (() => void) | undefined;
	try {
		const { ytConfig, challengeResponse, interpreterJavascript, interpreterCached } =
			await fetchInnerTubeChallenge(forceRefresh, fetchFn);
		diagnostics.challengeMs = Date.now() - startedAt;
		diagnostics.interpreterCached = interpreterCached;

		dom.window.yt = { config_: JSON.parse(ytConfig) };
		restoreGlobals = installBrowserGlobals(dom);
		assertBrowserRuntime(dom, userAgent);

		try {
			new Function(interpreterJavascript)();
		} catch (error) {
			throw new PoTokenError('interpreter', 'Interpreter failed to evaluate', { cause: error });
		}

		const session = await createWebPoSession(
			requestKey,
			challengeResponse,
			fetchFn,
			diagnostics
		);

		// Renew a little before YouTube's refresh threshold. Without a lifetime,
		// the session is used for this token only.
		const ttlSecs = session.estimatedTtlSecs ?? 0;
		const refreshSecs = session.mintRefreshThresholdSecs ?? 0;
		const lifetimeMs = Math.max(0, ttlSecs - refreshSecs - 60) * 1000;

		return {
			dom,
			session,
			restoreGlobals,
			requestKey,
			userAgent,
			expiresAt: Date.now() + lifetimeMs
		};
	} catch (error) {
		dom.window.close();
		restoreGlobals?.();
		throw error;
	}
}

/** Mints from the kept session, creating it first when missing or stale. */
async function runReusedMint(options: BrowserMintOptions): Promise<string> {
	const { runtime, userAgent, requestKey, contentBinding, forceRefresh = false } = options;
	const startedAt = Date.now();
	const diagnostics: BrowserMintDiagnostics = { runtime, contentBinding, userAgent };

	const mint = async (allowRetry: boolean): Promise<string> => {
		const reusable =
			!!keptSession &&
			!forceRefresh &&
			keptSession.requestKey === requestKey &&
			keptSession.userAgent === userAgent &&
			Date.now() < keptSession.expiresAt;

		if (!reusable) {
			await dropKeptSession();
			keptSession = await createKeptSession(options, diagnostics, startedAt);
		}
		diagnostics.integrityTokenReused = reusable;

		try {
			assertBrowserRuntime(keptSession!.dom, userAgent);
			return await mintWithSession(keptSession!.session, contentBinding, diagnostics);
		} catch (error) {
			// A kept VM that can no longer mint is replaced once.
			await dropKeptSession();
			if (reusable && allowRetry) return mint(false);
			throw error;
		}
	};

	try {
		const token = await mint(true);
		diagnostics.totalMs = Date.now() - startedAt;
		console.info('[PoToken] Minted', JSON.stringify(diagnostics));
		return token;
	} catch (error) {
		if (!diagnostics.failedStage) {
			diagnostics.failedStage = error instanceof PoTokenError ? error.stage : 'challenge';
		}
		diagnostics.totalMs = Date.now() - startedAt;
		console.warn(
			'[PoToken] Mint failed',
			JSON.stringify(diagnostics),
			error instanceof Error ? error.message : error
		);
		throw error;
	}
}

async function runMint({
	createDom,
	userAgent,
	runtime,
	requestKey,
	contentBinding,
	forceRefresh = false,
	fetchFn = fetch
}: BrowserMintOptions): Promise<string> {
	const startedAt = Date.now();
	const diagnostics: BrowserMintDiagnostics = { runtime, contentBinding, userAgent };

	// A fresh DOM per mint so no state from a previous VM leaks into this one.
	const dom = createDom();

	let restoreGlobals: (() => void) | undefined;
	try {
		// The challenge is fetched fresh for every mint; only the static
		// interpreter script may come from cache.
		const { ytConfig, challengeResponse, interpreterJavascript, interpreterCached } =
			await fetchInnerTubeChallenge(forceRefresh, fetchFn);
		diagnostics.challengeMs = Date.now() - startedAt;
		diagnostics.interpreterCached = interpreterCached;

		dom.window.yt = { config_: JSON.parse(ytConfig) };
		restoreGlobals = installBrowserGlobals(dom);
		assertBrowserRuntime(dom, userAgent);

		try {
			// Evaluate the interpreter in this DOM even when its source is cached,
			// so the VM entry point always belongs to the current environment.
			new Function(interpreterJavascript)();
		} catch (error) {
			throw new PoTokenError('interpreter', 'Interpreter failed to evaluate', { cause: error });
		}

		const token = await mintPoToken(
			requestKey,
			contentBinding,
			challengeResponse,
			fetchFn,
			diagnostics
		);
		diagnostics.totalMs = Date.now() - startedAt;
		console.info('[PoToken] Minted', JSON.stringify(diagnostics));
		return token;
	} catch (error) {
		if (!diagnostics.failedStage) {
			diagnostics.failedStage = error instanceof PoTokenError ? error.stage : 'challenge';
		}
		diagnostics.totalMs = Date.now() - startedAt;
		console.warn(
			'[PoToken] Mint failed',
			JSON.stringify(diagnostics),
			error instanceof Error ? error.message : error
		);
		throw error;
	} finally {
		// mintPoToken has already shut its VM down; nothing in this DOM is
		// needed any more. Restore the process globals so the host process is
		// not left with a closed DOM's window/navigator.
		dom.window.close();
		restoreGlobals?.();
	}
}
