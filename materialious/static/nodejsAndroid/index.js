const http = require('http');
const https = require('https');
const { createHttpsFetch, createPoTokenHandler, warmUpPoToken } = require('./poTokenServer');

const HOST = 'localhost';
const PORT = 3000;
const MAX_REDIRECTS = 10;

// Allow self-signed certificates and insecure LAN by default
let rejectUnauthorized = false;

const CORS_HEADERS = [
	'Origin',
	'X-Requested-With',
	'Content-Type',
	'Accept',
	'Authorization',
	'x-goog-visitor-id',
	'x-goog-api-key',
	'x-origin',
	'x-youtube-client-version',
	'x-youtube-client-name',
	'x-goog-api-format-version',
	'x-goog-authuser',
	'x-user-agent',
	'Accept-Language',
	'X-Goog-FieldMask',
	'Range',
	'Referer',
	'Cookie',
	'Content-Disposition',
	'__redirect',
	'__custom_return',
	'__sid_auth'
].join(', ');

const HOP_BY_HOP_HEADERS = [
	'connection',
	'keep-alive',
	'proxy-connection',
	'transfer-encoding',
	'upgrade'
];

// No socket limit, as before: requests are never queued behind slow ones.
const httpsKeepAliveAgent = new https.Agent({ keepAlive: true });
const httpKeepAliveAgent = new http.Agent({ keepAlive: true });

const CORS_ORIGIN = 'https://www.youtube.com';
const USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36(KHTML, like Gecko)';

function setCorsHeaders(req, res) {
	const origin = req && req.headers && req.headers.origin ? req.headers.origin : CORS_ORIGIN;
	res.setHeader('Access-Control-Allow-Origin', origin);
	res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
	res.setHeader('Access-Control-Allow-Headers', CORS_HEADERS);
	res.setHeader('Access-Control-Expose-Headers', '*');
	res.setHeader('Access-Control-Max-Age', '86400');
	res.setHeader('Access-Control-Allow-Credentials', 'true');
}

function proxyRequest(
	clientReq,
	clientRes,
	parsedUrl,
	bodyChunks = [],
	redirectCount = 0,
	retried = false
) {
	if (redirectCount > MAX_REDIRECTS) {
		clientRes.writeHead(508, { 'Content-Type': 'text/plain' });
		return clientRes.end('Too many redirects');
	}

	// Read the control headers once; redirects and retries call this again.
	if (!clientReq.proxyFlags) {
		clientReq.proxyFlags = {
			redirectAllowed: clientReq.headers.__redirect !== 'manual',
			returnHeadersAsJson: clientReq.headers.__custom_return === 'json-headers'
		};
		delete clientReq.headers.__redirect;
		delete clientReq.headers.__custom_return;
	}
	const { redirectAllowed, returnHeadersAsJson } = clientReq.proxyFlags;

	const isHttps = parsedUrl.protocol === 'https:';
	const httpClient = isHttps ? https : http;

	const proxyOptions = {
		method: clientReq.method,
		headers: {
			...clientReq.headers,
			host: parsedUrl.host,
			origin: parsedUrl.origin,
			'user-agent': USER_AGENT
		},
		// Reuse upstream connections: a new TLS handshake per request added
		// hundreds of milliseconds to every video segment.
		agent: isHttps ? httpsKeepAliveAgent : httpKeepAliveAgent,
		rejectUnauthorized: rejectUnauthorized
	};

	// Hop-by-hop headers belong to the WebView's connection, not the upstream one.
	for (const key of HOP_BY_HOP_HEADERS) {
		delete proxyOptions.headers[key];
	}

	if (clientReq.headers.__sid_auth) {
		proxyOptions.headers.cookie = clientReq.headers.__sid_auth;
		delete proxyOptions.headers.__sid_auth;
	}

	// Remove headers that may cause issues or be auto-managed
	for (const key of [
		'referer',
		'x-forwarded-for',
		'x-requested-with',
		'sec-ch-ua-mobile',
		'sec-ch-ua',
		'sec-ch-ua-platform'
	]) {
		delete proxyOptions.headers[key];
	}

	const proxyReq = httpClient.request(parsedUrl, proxyOptions, (proxyRes) => {
		// Handle redirects normally if redirectAllowed
		if (
			proxyRes.statusCode >= 300 &&
			proxyRes.statusCode < 400 &&
			proxyRes.headers.location &&
			redirectAllowed
		) {
			proxyRes.resume(); // discard response data
			const newUrl = new URL(proxyRes.headers.location, parsedUrl);
			return proxyRequest(clientReq, clientRes, newUrl, bodyChunks, redirectCount + 1);
		}

		const origin = clientReq && clientReq.headers && clientReq.headers.origin ? clientReq.headers.origin : CORS_ORIGIN;

		// Clean up existing CORS headers and restrictive security headers from upstream
		const cleanHeaders = {};
		for (const [key, value] of Object.entries(proxyRes.headers)) {
			const lowerKey = key.toLowerCase();
			if (
				!lowerKey.startsWith('access-control-') &&
				lowerKey !== 'content-security-policy' &&
				lowerKey !== 'x-frame-options' &&
				// Hop-by-hop: they describe the upstream connection, not the WebView's.
				!HOP_BY_HOP_HEADERS.includes(lowerKey)
			) {
				cleanHeaders[key] = value;
			}
		}

		if (returnHeadersAsJson) {
			const headersDict = {};
			for (const [key, value] of Object.entries(cleanHeaders)) {
				headersDict[key] = value;
			}

			const body = JSON.stringify(headersDict);

			clientRes.writeHead(200, {
				'Content-Type': 'application/json',
				'Access-Control-Allow-Origin': origin,
				'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
				'Access-Control-Allow-Headers': CORS_HEADERS,
				'Access-Control-Allow-Credentials': 'true',
				'Content-Length': Buffer.byteLength(body)
			});
			return clientRes.end(body);
		}

		clientRes.writeHead(proxyRes.statusCode, {
			...cleanHeaders,
			'Access-Control-Allow-Origin': origin,
			'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
			'Access-Control-Allow-Headers': CORS_HEADERS,
			'Access-Control-Expose-Headers': '*',
			'Access-Control-Allow-Credentials': 'true'
		});

		proxyRes.pipe(clientRes);
	});

	// Timeout handler
	proxyReq.setTimeout(120000, () => {
		proxyReq.destroy(new Error('Proxy request timed out'));
	});

	proxyReq.on('error', (err) => {
		// The WebView went away (e.g. Shaka aborted a finished segment).
		if (clientGone) return;
		// A kept-alive socket the server has just closed fails before any
		// response; send the request once more on a fresh connection.
		if (proxyReq.reusedSocket && err.code === 'ECONNRESET' && !retried && !clientRes.headersSent) {
			return proxyRequest(clientReq, clientRes, parsedUrl, bodyChunks, redirectCount, true);
		}
		console.error('Proxy request error:', err.message);
		if (!clientRes.headersSent) {
			clientRes.writeHead(500, { 'Content-Type': 'text/plain' });
		}
		clientRes.end(`Proxy error: ${err.message}`);
	});

	// Release the upstream request as soon as the WebView stops listening;
	// 'aborted' never fires once the request body has been read, which left
	// aborted segment requests open until the 120 s timeout.
	let clientGone = false;
	clientRes.on('close', () => {
		if (clientRes.writableFinished) return;
		clientGone = true;
		proxyReq.destroy();
	});

	// Write buffered body if present
	if (bodyChunks.length > 0) {
		proxyReq.write(Buffer.concat(bodyChunks));
	}

	proxyReq.end();
}

// PO tokens are minted here, not in the WebView: YouTube rejects tokens minted
// inside the app's WebView (see poTokenServer.js).
const poTokenFetch = createHttpsFetch({
	agent: undefined,
	maxHeaderSize: 128 * 1024,
	getRejectUnauthorized: () => rejectUnauthorized,
	userAgent: USER_AGENT
});
const handlePoTokenRequest = createPoTokenHandler({ fetchFn: poTokenFetch });

// Delay after start-up, so the app's first screen loads before jsdom does.
const PO_TOKEN_WARM_UP_DELAY_MS = 3000;

const server = http.createServer((req, res) => {
	setCorsHeaders(req, res);
	// One request per WebView connection. Kept-alive connections raced the
	// server's idle timeout, and a POST sent on one that had just closed failed
	// with "Failed to fetch". Upstream connections are still reused.
	res.setHeader('Connection', 'close');

	if (req.method === 'OPTIONS') {
		res.writeHead(204);
		return res.end();
	}

	if (req.method === 'POST' && req.url === '/po-token') {
		return void handlePoTokenRequest(req, res);
	}

	if (!req.url || req.url === '/') {
		res.writeHead(400, { 'Content-Type': 'text/plain' });
		return res.end('No URL provided.');
	}

	let targetUrl = req.url.slice(1);

	// Quick way to quickly send commands between app and nodejs backend.
	if (targetUrl === 'allow-insecure-requests') {
		rejectUnauthorized = false;
		res.writeHead(200);
		return res.end();
	} else if (targetUrl === 'deny-insecure-requests') {
		rejectUnauthorized = true;
		res.writeHead(200);
		return res.end();
	} else if (targetUrl === 'check-nodejs') {
		res.writeHead(200);
		return res.end();
	}

	if (!targetUrl.startsWith('http')) {
		targetUrl = 'http://' + targetUrl;
	}

	let parsedTarget;
	try {
		parsedTarget = new URL(targetUrl);
	} catch (err) {
		res.writeHead(400, { 'Content-Type': 'text/plain' });
		return res.end(`Invalid URL: ${err.message}`);
	}

	const bodyChunks = [];
	req.on('data', (chunk) => bodyChunks.push(chunk));
	req.on('end', () => {
		console.log('[NODE PROXY]', req.method, targetUrl.substring(0, 120));
		proxyRequest(req, res, parsedTarget, bodyChunks);
	});
});

server.listen(PORT, () => {
	console.log(`Proxy server running at http://${HOST}:${PORT}`);
	setTimeout(() => void warmUpPoToken({ fetchFn: poTokenFetch }), PO_TOKEN_WARM_UP_DELAY_MS);
});
