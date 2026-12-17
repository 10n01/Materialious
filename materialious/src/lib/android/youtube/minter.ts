import { fetchInnerTubeChallenge, mintPoToken } from '@materialious/shared';
import { corsProxyUrl, originalFetch } from '#lib/fetchProxy';

/**
 * Mints a WebPO token in the app's on-device Node.js runtime
 * (static/nodejsAndroid/poTokenServer.js). Tokens minted by BotGuard inside the
 * WebView are left pending by YouTube (stream protection status 2), so SABR
 * playback stops about a minute in; the same code in JSDOM is accepted.
 * The runtime keeps its integrity token between videos; `forceRefresh` makes
 * it attest again. Falls back to minting in the WebView if the runtime cannot mint.
 */
export async function androidPoTokenMinter(
	requestKey: string,
	contentBinding: string,
	forceRefresh = false
): Promise<string> {
	try {
		const resp = await originalFetch(`${corsProxyUrl}po-token`, {
			method: 'POST',
			signal: AbortSignal.timeout(60_000),
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ requestKey, contextData: contentBinding, forceRefresh })
		});

		if (!resp.ok) {
			let message = `HTTP ${resp.status}`;
			try {
				message = (await resp.json()).message ?? message;
			} catch {
				// Keep the status-based message.
			}
			throw new Error(message);
		}

		const token = await resp.text();
		if (!token) throw new Error('empty token');
		return token;
	} catch (error) {
		console.warn('[PoToken] On-device mint failed, minting in the WebView:', error);
		return await mintInWebView(requestKey, contentBinding);
	}
}

async function mintInWebView(requestKey: string, contentBinding: string): Promise<string> {
	const { ytConfig, challengeResponse, interpreterJavascript } = await fetchInnerTubeChallenge();

	window.yt = { config_: JSON.parse(ytConfig) };

	const interpreterHash = challengeResponse.bgChallenge?.interpreterHash;

	if (interpreterHash && !document.getElementById(interpreterHash)) {
		const script = document.createElement('script');
		script.type = 'text/javascript';
		script.id = interpreterHash;
		script.textContent = interpreterJavascript;
		document.head.appendChild(script);
	}

	return await mintPoToken(requestKey, contentBinding, challengeResponse);
}
