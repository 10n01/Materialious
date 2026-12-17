import shaka from 'shaka-player/dist/shaka-player.ui';

import {
	createSegmentCacheKeyFromMetadata,
	getUniqueFormatId,
	type CacheManager,
	type RequestMetadataManager
} from 'googlevideo/utils';

import type { SabrFormat } from 'googlevideo/shared-types';

import {
	SabrUmpProcessor,
	type RequestFilter,
	type ResponseFilter,
	type SabrPlayerAdapter,
	type SabrRequestMetadata,
	type UmpProcessingResult
} from 'googlevideo/sabr-streaming-adapter';

import {
	asMap,
	createRecoverableError,
	headersToGenericObject,
	makeResponse
} from '#lib/player/sabr/helpers';

interface ShakaResponseArgs {
	uri: string;
	request: shaka.extern.Request;
	requestType: shaka.net.NetworkingEngine.RequestType;
	response: Response;
	arrayBuffer?: Uint8Array | ArrayBuffer;
}

function isGoogleVideoURL(url: string): boolean {
	if (url.startsWith('sabr://')) {
		return true;
	}

	const [urlPart, queryPart = ''] = url.split('?');

	if (urlPart.endsWith('/videoplayback')) {
		const params = new URLSearchParams(queryPart);
		return (
			params.get('source') === 'youtube' ||
			params.has('sabr') ||
			params.has('lsig') ||
			params.has('expire')
		);
	} else if (urlPart.includes('/videoplayback/')) {
		const pathParts = urlPart.split('/');
		return ['videoplayback', 'sabr', 'lsig', 'expire'].some((part) => pathParts.includes(part));
	}

	return false;
}

export class ShakaPlayerAdapter implements SabrPlayerAdapter {
	// Shaka keeps one handler per URL scheme, for every player on the page.
	private static schemeOwner: ShakaPlayerAdapter | null = null;

	protected player: shaka.Player | null = null;
	/**
	 * Called with the stream protection status of each SABR response that has
	 * one: 1 means the PO token is accepted, 2 pending, 3 rejected.
	 */
	public onStreamProtectionStatus?: (status: number) => void;
	private requestMetadataManager?: RequestMetadataManager;
	private cacheManager?: CacheManager | null;
	private abortController?: AbortController;

	private requestFilter?: (
		type: shaka.net.NetworkingEngine.RequestType,
		request: shaka.extern.Request,
		context?: shaka.extern.RequestContext
	) => Promise<void>;
	private responseFilter?: (
		type: shaka.net.NetworkingEngine.RequestType,
		response: shaka.extern.Response,
		context?: shaka.extern.RequestContext
	) => Promise<void>;

	public initialize(
		player: shaka.Player,
		requestMetadataManager: RequestMetadataManager,
		cacheManager: CacheManager | null
	): void {
		this.player = player;
		this.requestMetadataManager = requestMetadataManager;
		this.cacheManager = cacheManager;

		const networkingEngine = shaka.net.NetworkingEngine;
		const schemes = ['http', 'https', 'sabr'];

		if (!shaka.net.HttpFetchPlugin.isSupported())
			throw new Error('The Fetch API is not supported in this browser.');

		schemes.forEach((scheme) => {
			networkingEngine.registerScheme(
				scheme,
				this.parseRequest.bind(this),
				networkingEngine.PluginPriority.PREFERRED
			);
		});
		ShakaPlayerAdapter.schemeOwner = this;
	}

	private parseRequest(
		uri: string,
		request: shaka.extern.Request,
		requestType: shaka.net.NetworkingEngine.RequestType,
		progressUpdated: shaka.extern.ProgressUpdated,
		headersReceived: shaka.extern.HeadersReceived,
		config: shaka.extern.SchemePluginConfig
	): shaka.extern.IAbortableOperation<shaka.extern.Response> {
		const headers = new Headers();
		asMap(request.headers).forEach((value, key) => {
			headers.append(key as string, value);
		});

		const controller = new AbortController();
		this.abortController = controller;

		const init: RequestInit = {
			body: (request.body as any) || undefined,
			headers,
			method: request.method,
			signal: this.abortController.signal,
			credentials: request.allowCrossSiteCredentials ? 'include' : undefined
		};

		const abortStatus = { canceled: false, timedOut: false };

		const minBytes = config.minBytesForProgressEvents || 0;

		const pendingRequest = this.request(
			uri,
			request,
			requestType,
			init,
			controller,
			abortStatus,
			progressUpdated,
			headersReceived,
			minBytes
		);

		const operation = new shaka.util.AbortableOperation(pendingRequest, () => {
			abortStatus.canceled = true;
			controller.abort();
			return Promise.resolve();
		});

		const timeoutMs = request.retryParameters.timeout;
		if (timeoutMs) {
			const timer = new shaka.util.Timer(() => {
				abortStatus.timedOut = true;
				controller.abort();
				console.warn('[ShakaPlayerAdapter]', 'Request aborted due to timeout:', uri, requestType);
			});
			timer.tickAfter(timeoutMs / 1000);
			operation.finally(() => timer.stop());
		}

		return operation;
	}

	private async handleCachedRequest(
		requestMetadata: SabrRequestMetadata,
		uri: string,
		request: shaka.extern.Request,
		progressUpdated: shaka.extern.ProgressUpdated,
		headersReceived: shaka.extern.HeadersReceived,
		requestType: shaka.net.NetworkingEngine.RequestType
	): Promise<shaka.extern.Response | null> {
		if (!requestMetadata.byteRange || !this.cacheManager) {
			return null;
		}

		const segmentKey = createSegmentCacheKeyFromMetadata(requestMetadata);

		let arrayBuffer = (
			requestMetadata.isInit
				? this.cacheManager.getInitSegment(segmentKey)
				: this.cacheManager.getSegment(segmentKey)
		)?.buffer as ArrayBuffer;

		if (!arrayBuffer) {
			return null;
		}

		if (requestMetadata.isInit) {
			arrayBuffer = arrayBuffer.slice(
				requestMetadata.byteRange.start,
				requestMetadata.byteRange.end + 1
			);
		}

		const headers = {
			'content-type': requestMetadata.format?.mimeType?.split(';')[0] || '',
			'content-length': arrayBuffer.byteLength.toString(),
			'x-shaka-from-cache': 'true'
		};

		headersReceived(headers);
		progressUpdated(0, arrayBuffer.byteLength, 0);

		return makeResponse(headers, arrayBuffer, 200, uri, uri, request, requestType);
	}

	private async handleUmpResponse(
		response: Response,
		requestMetadata: SabrRequestMetadata,
		uri: string,
		request: shaka.extern.Request,
		requestType: shaka.net.NetworkingEngine.RequestType,
		progressUpdated: shaka.extern.ProgressUpdated,
		abortController: AbortController,
		minBytes: number
	): Promise<shaka.extern.Response> {
		let lastTime = Date.now();
		const startTime = lastTime;

		const sabrUmpReader = new SabrUmpProcessor(requestMetadata, this.cacheManager ?? undefined);

		const checkResultIntegrity = (result: UmpProcessingResult) => {
			if (
				!result.data &&
				(!!requestMetadata.error ||
					requestMetadata.streamInfo?.streamProtectionStatus?.status === 3) &&
				!requestMetadata.streamInfo?.sabrContextUpdate
			) {
				throw createRecoverableError('Server streaming error', requestMetadata);
			}
		};

		const shouldReturnEmptyResponse = () => {
			return (
				requestMetadata.isSABR &&
				(requestMetadata.streamInfo?.redirect || requestMetadata.streamInfo?.sabrContextUpdate)
			);
		};

		// A response without media (a redirect, or a context update that asks to wait)
		// is followed up by the SABR adapter, after any backoff YouTube asked for. Without
		// a progress report Shaka would count that wait as download time: the first
		// one, about 4 s, made it estimate ~350 kbps and start at 144p. Report the real
		// read time; Shaka ignores samples this small.
		const reportEmptyResponse = (bytes: number) => {
			try {
				progressUpdated(Date.now() - startTime, bytes, 0);
			} catch {
				/** no-op */
			}
		};

		try {
			// Fetch returning a ReadableStream response body is not currently
			// supported by all browsers.
			// Browser compatibility:
			// https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API
			// If it is not supported, returning the whole segment when
			// it's ready (as xhr)
			if (!response.body) {
				const arrayBuffer = await response.arrayBuffer();
				const currentTime = Date.now();

				progressUpdated(currentTime - lastTime, arrayBuffer.byteLength, 0);

				const result = await sabrUmpReader.processChunk(new Uint8Array(arrayBuffer));

				if (result) {
					checkResultIntegrity(result);
					return this.createShakaResponse({
						uri,
						request,
						requestType,
						response,
						arrayBuffer: result.data
					});
				}

				if (shouldReturnEmptyResponse()) {
					reportEmptyResponse(arrayBuffer.byteLength);
					return this.createShakaResponse({
						uri,
						request,
						requestType,
						response,
						arrayBuffer: undefined
					});
				}

				throw createRecoverableError(
					'Empty response with no redirect information',
					requestMetadata
				);
			} else {
				const reader = response.body.getReader();

				let loaded = 0;
				let lastLoaded = 0;
				let received = 0;
				let contentLength;

				while (!abortController.signal.aborted) {
					let readObj;
					try {
						readObj = await reader.read();
					} catch {
						// If we abort the request while reading, we'll get an error here. Just ignore it.
						break;
					}

					const { value, done } = readObj;

					if (done) {
						// If we got here, we read the whole response but there was no segment data; it means we must follow a
						// redirect, or handle protocol updates.
						if (shouldReturnEmptyResponse()) {
							reportEmptyResponse(received);
							return this.createShakaResponse({
								uri,
								request,
								requestType,
								response,
								arrayBuffer: undefined
							});
						}
						throw createRecoverableError(
							'Empty response with no redirect information',
							requestMetadata
						);
					}

					received += value.byteLength;
					const result = await sabrUmpReader.processChunk(value);

					const segmentInfo = sabrUmpReader.getSegmentInfo();

					if (segmentInfo) {
						if (!contentLength) {
							contentLength = segmentInfo.mediaHeader.segmentLengthBytes;
						}

						loaded += segmentInfo.lastChunkSize || 0;
						segmentInfo.lastChunkSize = 0;
					}

					const currentTime = Date.now();
					const chunkSize = loaded - lastLoaded;

					// If the time between last time and this time we got
					// progress event is long enough, or if a whole segment
					// is downloaded, call progressUpdated().
					if ((currentTime - lastTime > 100 && chunkSize >= minBytes) || result) {
						// If we have a result, check its integrity before attempting anything.
						if (result) checkResultIntegrity(result);
						if (contentLength) {
							const numBytesRemaining = result ? 0 : parseInt(contentLength) - loaded;
							try {
								progressUpdated(currentTime - lastTime, chunkSize, numBytesRemaining);
							} catch {
								/** no-op */
							} finally {
								lastLoaded = loaded;
								lastTime = currentTime;
							}
						}
					}

					if (result) {
						abortController.abort();
						return this.createShakaResponse({
							uri,
							request,
							requestType,
							response,
							arrayBuffer: result.data
						});
					}
				}

				// Unreachable if the loop is aborted correctly.
				throw createRecoverableError(
					'UMP stream processing was aborted but did not produce a result.',
					requestMetadata
				);
			}
		} finally {
			sabrUmpReader.dispose();
			const protectionStatus = requestMetadata.streamInfo?.streamProtectionStatus?.status;
			if (protectionStatus) {
				try {
					this.onStreamProtectionStatus?.(protectionStatus);
				} catch {
					// A listener must not break segment loading.
				}
			}
		}
	}

	private async request(
		uri: string,
		request: shaka.extern.Request,
		requestType: shaka.net.NetworkingEngine.RequestType,
		init: RequestInit,
		abortController: AbortController,
		abortStatus: { canceled: boolean; timedOut: boolean },
		progressUpdated: shaka.extern.ProgressUpdated,
		headersReceived: shaka.extern.HeadersReceived,
		minBytes: number
	): Promise<shaka.extern.Response> {
		try {
			const requestMetadata = this.requestMetadataManager?.getRequestMetadata(uri);

			// Check the cache first.
			if (requestMetadata) {
				const cachedResponse = await this.handleCachedRequest(
					requestMetadata,
					uri,
					request,
					progressUpdated,
					headersReceived,
					requestType
				);
				if (cachedResponse) {
					return cachedResponse;
				}
			}

			const response = await fetch(uri, init);
			headersReceived(headersToGenericObject(response.headers));

			if (
				requestMetadata &&
				init.method !== 'HEAD' &&
				response.headers.get('content-type') === 'application/vnd.yt-ump'
			) {
				return this.handleUmpResponse(
					response,
					requestMetadata,
					uri,
					request,
					requestType,
					progressUpdated,
					abortController,
					minBytes
				);
			}

			// Handle other requests normally.
			const lastTime = Date.now();

			const arrayBuffer = await response.arrayBuffer();
			const currentTime = Date.now();

			progressUpdated(currentTime - lastTime, arrayBuffer.byteLength, 0);

			return this.createShakaResponse({
				uri,
				request,
				requestType,
				response,
				arrayBuffer
			});
		} catch (error) {
			if (abortStatus.canceled) {
				throw new shaka.util.Error(
					shaka.util.Error.Severity.RECOVERABLE,
					shaka.util.Error.Category.NETWORK,
					shaka.util.Error.Code.OPERATION_ABORTED,
					uri,
					requestType
				);
			} else if (abortStatus.timedOut) {
				throw new shaka.util.Error(
					shaka.util.Error.Severity.RECOVERABLE,
					shaka.util.Error.Category.NETWORK,
					shaka.util.Error.Code.TIMEOUT,
					uri,
					requestType
				);
			}
			throw new shaka.util.Error(
				shaka.util.Error.Severity.RECOVERABLE,
				shaka.util.Error.Category.NETWORK,
				shaka.util.Error.Code.HTTP_ERROR,
				uri,
				error,
				requestType
			);
		}
	}

	public checkPlayerStatus(): asserts this is { player: shaka.Player } & this {
		if (!this.player) {
			throw new Error('Player not initialized');
		}
	}

	public getPlayerTime() {
		this.checkPlayerStatus();
		return this.player.getMediaElement()?.currentTime || 0;
	}

	public getPlaybackRate() {
		this.checkPlayerStatus();
		return this.player.getPlaybackRate();
	}

	public getBandwidthEstimate() {
		this.checkPlayerStatus();
		return this.player.getStats().estimatedBandwidth;
	}

	public getActiveTrackFormats(
		activeFormat: SabrFormat,
		sabrFormats: SabrFormat[]
	): {
		videoFormat?: SabrFormat;
		audioFormat?: SabrFormat;
	} {
		this.checkPlayerStatus();

		const activeVariant = this.player
			.getVariantTracks()
			.find(
				(track) =>
					getUniqueFormatId(activeFormat) ===
					(activeFormat.width ? track.originalVideoId : track.originalAudioId)
			);

		if (!activeVariant) {
			return { videoFormat: undefined, audioFormat: undefined };
		}

		const formatMap = new Map(sabrFormats.map((format) => [getUniqueFormatId(format), format]));

		return {
			videoFormat: activeVariant.originalVideoId
				? formatMap.get(activeVariant.originalVideoId)
				: undefined,
			audioFormat: activeVariant.originalAudioId
				? formatMap.get(activeVariant.originalAudioId)
				: undefined
		};
	}

	public registerRequestInterceptor(interceptor: RequestFilter): void {
		this.checkPlayerStatus();

		const networkingEngine = this.player.getNetworkingEngine();
		if (!networkingEngine) return;

		// Shaka runs the filters again on every retry, over the same request object it
		// already passed through once: by then rewritten from its sabr: address to the
		// real URL, its Range header gone and its body replaced. googlevideo then sends
		// a bare 2-byte UMP body, the server answers sabr.malformed_config, and every
		// retry after it fails the same way: playback freezes after a seek or a resume.
		// Each pass starts again from the request as it first came in.
		const originals = new WeakMap<
			shaka.extern.Request,
			{ uris: string[]; method: string; headers: Record<string, string>; body: unknown }
		>();

		this.requestFilter = async (type, request, context) => {
			if (type !== shaka.net.NetworkingEngine.RequestType.SEGMENT) return;

			const original = originals.get(request);
			if (original) {
				request.uris = [...original.uris];
				request.method = original.method;
				request.headers = { ...original.headers };
				request.body = original.body as typeof request.body;
			} else {
				if (!isGoogleVideoURL(request.uris[0])) return;
				originals.set(request, {
					uris: [...request.uris],
					method: request.method,
					headers: { ...request.headers },
					body: request.body
				});
			}

			const modifiedRequest = await interceptor({
				headers: request.headers,
				url: request.uris[0],
				method: request.method,
				segment: {
					getStartTime: () => context?.segment?.getStartTime() ?? null,
					isInit: () => !context?.segment
				},
				body: request.body
			});

			if (modifiedRequest) {
				request.uris = modifiedRequest.url ? [modifiedRequest.url] : request.uris;
				request.method = modifiedRequest.method || request.method;
				request.headers = modifiedRequest.headers || request.headers;
				request.body = modifiedRequest.body || request.body;
			}
		};

		networkingEngine.registerRequestFilter(this.requestFilter);
	}

	public registerResponseInterceptor(interceptor: ResponseFilter): void {
		this.checkPlayerStatus();
		const networkingEngine = this.player.getNetworkingEngine();
		if (!networkingEngine) return;

		this.responseFilter = async (type, response, context) => {
			if (
				type !== shaka.net.NetworkingEngine.RequestType.SEGMENT ||
				!isGoogleVideoURL(response.uri)
			)
				return;

			const modifiedResponse = await interceptor({
				url: response.originalRequest.uris[0],
				method: response.originalRequest.method,
				headers: response.headers,
				data: response.data,
				makeRequest: async (url: string, headers: Record<string, string>) => {
					const retryParameters = this.player!.getConfiguration().streaming.retryParameters;
					const redirectRequest = shaka.net.NetworkingEngine.makeRequest([url], retryParameters);
					Object.assign(redirectRequest.headers, headers);

					const requestOperation = networkingEngine.request(type, redirectRequest, context);
					const redirectResponse = await requestOperation.promise;

					return {
						url: redirectResponse.uri,
						method: redirectResponse.originalRequest.method,
						headers: redirectResponse.headers,
						data: redirectResponse.data
					};
				}
			});

			if (modifiedResponse) {
				response.data = modifiedResponse.data ?? response.data;
				Object.assign(response.headers, modifiedResponse.headers);
			}
		};

		networkingEngine.registerResponseFilter(this.responseFilter);
	}

	public createShakaResponse(args: ShakaResponseArgs): shaka.extern.Response {
		return makeResponse(
			headersToGenericObject(args.response.headers),
			(args.arrayBuffer as any) || new ArrayBuffer(0),
			args.response.status,
			args.uri,
			args.response.url,
			args.request,
			args.requestType
		);
	}

	public dispose(): void {
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = undefined;
		}

		if (this.player) {
			const networkingEngine = this.player.getNetworkingEngine();

			if (networkingEngine && this.requestFilter && this.responseFilter) {
				networkingEngine.unregisterRequestFilter(this.requestFilter);
				networkingEngine.unregisterResponseFilter(this.responseFilter);
			}

			// Unregistering a scheme leaves no handler at all, not Shaka's own: every
			// later (Invidious) video then failed to load until the app restarted.
			// Put Shaka's HTTP handler back, unless a newer adapter took over already.
			if (ShakaPlayerAdapter.schemeOwner === this) {
				ShakaPlayerAdapter.schemeOwner = null;
				const networkingEngine = shaka.net.NetworkingEngine;
				networkingEngine.unregisterScheme('sabr');
				const httpPlugin = shaka.net.HttpFetchPlugin.isSupported()
					? shaka.net.HttpFetchPlugin.parse
					: shaka.net.HttpXHRPlugin.parse;
				for (const scheme of ['http', 'https']) {
					networkingEngine.unregisterScheme(scheme);
					networkingEngine.registerScheme(
						scheme,
						httpPlugin,
						networkingEngine.PluginPriority.PREFERRED,
						true
					);
				}
			}

			this.player = null;
		}
	}
}
