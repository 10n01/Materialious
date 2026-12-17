import { BotGuardClient } from 'bgutils-js/botguard';
import { WebPoMinter } from 'bgutils-js/webpo';
import { buildURL, getHeaders, parseLooseJSON, USER_AGENT } from 'bgutils-js/utils';
import type { WebPoSignalOutput } from 'bgutils-js/shared-types';
import type { IRawResponse } from 'youtubei.js';

export interface InnerTubeChallenge {
	ytConfig: string;
	challengeResponse: IRawResponse;
	interpreterJavascript: string;
}

// A BotGuard challenge is used once: tokens minted from a reused challenge stay
// pending (stream protection status 2) and SABR stops about a minute in. Only the
// interpreter script, which is static per URL, is kept.
let cachedInterpreter: { url: string; javascript: string } | undefined;

export async function fetchInnerTubeChallenge(): Promise<InnerTubeChallenge> {
	const pageResponse = await fetch('https://www.youtube.com', {
		headers: {
			accept: '*/*',
			'accept-language': 'en-US,en;q=0.7',
			'user-agent': USER_AGENT
		}
	});

	if (!pageResponse.ok) {
		throw new Error('Unable to fetch YouTube page');
	}

	const pageHtml = await pageResponse.text();

	const ytConfig = pageHtml.match(/ytcfg\.set\(({.+?})\);/s)?.[1];
	if (!ytConfig) {
		throw new Error('Could not find ytcfg in page HTML');
	}

	const initialAttestationData = pageHtml.match(/window\.ytAtN\(\s*({[\s\S]*?})\s*\)/);
	if (!initialAttestationData) {
		throw new Error('Could not find challenge in page HTML');
	}

	const initialAttestationDataJson = parseLooseJSON(initialAttestationData[1]);
	const challengeResponse = initialAttestationDataJson.R as IRawResponse;

	if (!challengeResponse.bgChallenge) {
		throw new Error('Could not get BotGuard challenge');
	}

	const interpreterUrl =
		challengeResponse.bgChallenge.interpreterUrl
			.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;

	if (!interpreterUrl) {
		throw new Error('Could not find interpreter URL');
	}

	const cached = cachedInterpreter;
	let interpreterJavascript = cached && cached.url === interpreterUrl ? cached.javascript : '';

	if (!interpreterJavascript) {
		const bgScriptResponse = await fetch(`https:${interpreterUrl}`);

		if (!bgScriptResponse.ok) {
			throw new Error('Unable to fetch interpreter');
		}

		interpreterJavascript = await bgScriptResponse.text();

		if (!interpreterJavascript) {
			throw new Error('Could not load VM');
		}

		cachedInterpreter = { url: interpreterUrl, javascript: interpreterJavascript };
	}

	return { ytConfig, challengeResponse, interpreterJavascript };
}

export async function mintPoToken(
	requestKey: string,
	visitorData: string,
	challengeResponse: IRawResponse
): Promise<string> {
	if (!challengeResponse.bgChallenge) {
		throw new Error('Could not get BotGuard challenge');
	}

	const botGuardClient = await BotGuardClient.create({
		program: challengeResponse.bgChallenge.program,
		globalName: challengeResponse.bgChallenge.globalName,
		globalObject: globalThis
	});

	const webPoSignalOutput: WebPoSignalOutput = [];
	const botguardResponse = await botGuardClient.snapshot({ webPoSignalOutput });

	const integrityTokenResponse = await fetch(buildURL('GenerateIT', true), {
		method: 'POST',
		headers: getHeaders(),
		body: JSON.stringify([requestKey, botguardResponse])
	});

	const integrityTokenJson = (await integrityTokenResponse.json()) as [
		string,
		number,
		number,
		string
	];

	const [integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken] =
		integrityTokenJson;

	if (!integrityToken) {
		throw new Error('Could not get integrity token');
	}

	const webPoMinter = await WebPoMinter.create(
		{ integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken },
		webPoSignalOutput
	);

	return await webPoMinter.mintAsWebsafeString(decodeURIComponent(visitorData));
}
