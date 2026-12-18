import Innertube, { UniversalCache, YTNodes, type Helpers } from 'youtubei.js';
import { USER_AGENT } from 'bgutils-js/utils';
import { getInnertube } from '.';
import type { Video } from '../model';
import { invidiousItemSchema } from './schema';

// YouTube removed its Trending page (2025). These sources still carry
// region-specific "what's popular now" lists and work without Invidious.
export type TrendingCategory = 'news' | 'finance' | 'business' | 'music' | 'karaoke' | 'sports';

// Music: YouTube's results for this search, in its order (mostly hour-long
// compilations from mix channels), without TikTok remix ones. Searched once a day.
const MUSIC_QUERY = 'Top Trend nhac Viet';
const MUSIC_SKIP_TITLE = (title: string) => /remix/i.test(title) && /tik ?tok/i.test(title);
const MUSIC_MAX_PAGES = 4;

// News: the newest videos (last 24 hours) from major Vietnamese news outlets.
// (YouTube's News channel was mostly weather bulletins.) Searching an outlet's
// name with an upload-date filter returns mostly that outlet's own videos.
const NEWS_OUTLETS = [
	'VTV24',
	'VTC NEWS',
	'Báo Tuổi Trẻ',
	'Báo Thanh Niên',
	'Tiền Phong TV',
	'ANTV - Truyền hình Công an Nhân dân',
	'HTV Tin Tức',
	'Báo Nhân Dân',
	'Báo Dân trí',
	'Báo Lao Động',
	'Báo Người Lao Động',
	'Báo VietNamNet',
	'Báo Pháp Luật TP HCM',
	'Báo Điện tử Tiếng nói Việt Nam (VOV)',
	'QPVN - Truyền Hình Quốc Phòng Việt Nam',
	'Báo Quân đội nhân dân',
	'THVL 24News',
	'Báo Sức khỏe & Đời sống',
	'60 Giây Official'
];
const PER_OUTLET = 2;
// Weather bulletins and livestreams are left out; world news from these outlets stays.
const NEWS_SKIP_TITLE =
	/thời tiết|không khí lạnh|rét đậm|rét hại|mưa lớn|bão số|dự báo|trực tiếp|#shorts/i;

// The Sports destination channel is global (mostly Latin American), so
// sports uses this week's most popular Vietnamese football videos instead.
const SPORTS_QUERY = 'bóng đá';

// Finance: this week's top global market news, from global (US, English)
// YouTube rather than the user's region. These outlets also post politics and
// features, so only market topics are kept.
const FINANCE_OUTLETS = [
	'CNBC Television',
	'Bloomberg Television',
	'Yahoo Finance',
	'Reuters',
	'Financial Times',
	'The Wall Street Journal',
	'Fox Business',
	'CNBC',
	'Bloomberg Podcasts',
	'Kitco NEWS',
	'Schwab Network'
];
const FINANCE_TOPIC =
	/\b(stocks?|markets?|wall street|fed|federal reserve|powell|interest rates?|rate (cut|hike)s?|inflation|cpi|recession|economy|economic|gdp|jobs report|earnings|dow|s&p|nasdaq|bonds?|yields?|treasur(y|ies)|dollar|currenc(y|ies)|oil|gold|silver|bitcoin|crypto|banks?|banking|investors?|investing|ipo|bull|bear|rally|sell-?off|crash|bubble|tariffs?|trade war|nvidia|tesla|apple|microsoft|amazon|valuation|hedge fund|private credit|debt|mortgage)\b/i;

// Karaoke: Vietnamese karaoke videos of any age that are popular now. YouTube shares
// no views-per-month or search-volume figure; its default search order is the
// closest: it puts what people watch and pick now first, old or new. Several
// searches are merged ("karaoke 6 số" mostly returns lottery streams).
const KARAOKE_QUERIES = [
	'karaoke beat chuẩn',
	'karaoke',
	'karaoke tone nam',
	'karaoke tone nữ',
	'karaoke song ca'
];
const KARAOKE_PER_CHANNEL = 3;
const VIETNAMESE_LETTERS = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;

// Business: videos of the last 3 months with over 100k views on building a one-person
// company and running a team of AI agents, most viewed first (fewer than 20 when
// not enough qualify). Searched in English only: Vietnamese ones on the topic stay
// far below 100k views. Kept by title, as a popularity-sorted search drifts off topic.
// YouTube's upload-date filter has no "3 months": this year's results, 2 pages each.
const BUSINESS_QUERIES_EN = [
	'one person company AI',
	'one person business AI agents',
	'solo founder AI agents',
	'orchestrate AI agents',
	'multi agent AI workflow',
	'AI agent team business'
];
const BUSINESS_MIN_VIEWS = 100_000;
const BUSINESS_PAGES = 2;
const ONE_PERSON =
	/one[- ]person|1[- ]person|solo ?founder|solopreneur|one[- ]man (business|company)|\b(0|zero|no) employees|một người|một mình/i;
const ONE_PERSON_CONTEXT =
	/\b(ai|claude|gpt|chatgpt|gemini|llm)\b|compan(y|ies)|business|startup|công ty|doanh nghiệp/i;
const AGENTS = /\bagents?\b|agentic|multi-agent|tác nhân/i;
// Agents put to work together, or running a business, not just "an AI agent".
const AGENTS_AT_WORK =
	/orchestrat|\bteams?\b|multi|business|compan(y|ies)|employees|workforce|workflow|fleet|swarm|\brun\b|running|manag|parallel|startup|founder|\bceo\b|agency|\b\d+ (ai )?agents|đội|phòng ban|điều phối|doanh nghiệp|kinh doanh|công ty|song song|nhân viên/i;
// Letters only Vietnamese uses (French and Spanish share à, é, â…).
const VIETNAMESE_ONLY = /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỷỹỵĩũ]/i;
// English: no letters beyond ASCII, and a common English word.
// (ー: a Japanese long-vowel dash some English titles use as a separator.)
const NON_ASCII_LETTER = /[^\x00-\x7F\p{Emoji}\p{P}\p{S}\s\u30FC]/u;
const ENGLISH_WORD =
	/\b(a|an|on|at|by|from|we|our|me|the|to|with|how|you|your|my|of|for|and|is|are|in|this|what|why|just|build|make|stop|can|will|it|i)\b/i;

function isBusinessTopic(title: string): boolean {
	return (
		(ONE_PERSON.test(title) && ONE_PERSON_CONTEXT.test(title)) ||
		(AGENTS.test(title) && AGENTS_AT_WORK.test(title))
	);
}

function isEnglishOrVietnamese(title: string): boolean {
	return (
		VIETNAMESE_ONLY.test(title) || (!NON_ASCII_LETTER.test(title) && ENGLISH_WORD.test(title))
	);
}

// Videos shown per tab, and the oldest publish age kept (none: any age).
const TAB_LIMIT: Record<TrendingCategory, number> = {
	news: 20,
	finance: 20,
	business: 20,
	music: 20,
	karaoke: 20,
	sports: 12
};
const MAX_AGE_DAYS: Record<TrendingCategory, number | undefined> = {
	news: 31,
	finance: 31,
	business: 92,
	music: undefined,
	karaoke: undefined,
	sports: 31
};

const CACHE_MS = 10 * 60 * 1000;
// Holds each tab's full list.
const cache = new Map<TrendingCategory, { at: number; videos: Video[] }>();

function toVideo(node: Helpers.YTNode): Video | undefined {
	const video = invidiousItemSchema(node);
	if (video?.type !== 'video' || !video.videoId) return undefined;

	// Playlist lockups list the channel on the first row and
	// "views • published" on the second; the shared schema assumes one row.
	if (node.is(YTNodes.LockupView)) {
		const rows = node.metadata?.metadata?.metadata_rows ?? [];
		if (rows.length >= 2) {
			video.author = rows[0]?.metadata_parts?.[0]?.text?.text ?? '';
			video.viewCountText = rows[1]?.metadata_parts?.[0]?.text?.text ?? '';
			video.publishedText = rows[1]?.metadata_parts?.[1]?.text?.text ?? '';
		}
	}
	return video;
}

const MINUTES_PER_UNIT: [RegExp, number][] = [
	[/^(mo|months?|tháng)$/, 30 * 24 * 60],
	[/^(s|secs?|seconds?|giây)$/, 0],
	[/^(m|mins?|minutes?|phút)$/, 1],
	[/^(h|hrs?|hours?|giờ)$/, 60],
	[/^(d|days?|ngày)$/, 24 * 60],
	[/^(w|wks?|weeks?|tuần)$/, 7 * 24 * 60],
	[/^(y|yrs?|years?|năm)$/, 365 * 24 * 60]
];

/** Age in minutes from "11d ago", "3 weeks ago", "Streamed 2w ago", "47 phút trước"… */
function ageInMinutes(text: string): number | undefined {
	const match = text.toLowerCase().match(/(\d+)\s*(\p{L}+)/u);
	if (!match) return undefined;
	const unit = MINUTES_PER_UNIT.find(([pattern]) => pattern.test(match[2]));
	return unit ? Number(match[1]) * unit[1] : undefined;
}

/** Videos with an unknown publish time are left out too. */
function isRecent(video: Video, maxAgeDays: number): boolean {
	const age = ageInMinutes(video.publishedText ?? '');
	return age !== undefined && age <= maxAgeDays * 24 * 60;
}

function newestFirst(a: Video, b: Video): number {
	return (
		(ageInMinutes(a.publishedText ?? '') ?? Infinity) -
		(ageInMinutes(b.publishedText ?? '') ?? Infinity)
	);
}

const COUNT_SUFFIX: [RegExp, number][] = [
	[/^(k|n|nghìn|ngàn)$/, 1e3],
	[/^(m|tr|triệu)$/, 1e6],
	[/^(b|t|tỷ)$/, 1e9]
];

/** View count from "10M views", "2.6M", "3,5 Tr lượt xem", "12.345 lượt xem"… */
function parseViews(video: Video): number {
	if (video.viewCount) return video.viewCount;
	const match = (video.viewCountText ?? '').toLowerCase().match(/([\d.,]+)\s*(\p{L}*)/u);
	if (!match) return 0;
	const suffix = COUNT_SUFFIX.find(([pattern]) => pattern.test(match[2]));
	// With a suffix the separator is decimal ("2.6M", "3,5 Tr"); without one it groups thousands.
	const number = suffix
		? Number(match[1].replace(',', '.'))
		: Number(match[1].replace(/[.,]/g, ''));
	return Number.isFinite(number) ? number * (suffix?.[1] ?? 1) : 0;
}

function titleKey(title: string): string {
	return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Videos with the same title (an outlet's re-upload, a cut-down copy): keeps the longer. */
function dropSameTitle(videos: Video[]): Video[] {
	// The kept copy takes the place of the first one, so the order stays.
	const kept: Video[] = [];
	const indexByTitle = new Map<string, number>();
	for (const video of videos) {
		const key = titleKey(video.title);
		const index = indexByTitle.get(key);
		if (index === undefined) {
			indexByTitle.set(key, kept.length);
			kept.push(video);
		} else if (video.lengthSeconds > kept[index].lengthSeconds) {
			kept[index] = video;
		}
	}
	return kept;
}

function uniqueVideos(nodes: Iterable<Helpers.YTNode>): Video[] {
	const videos: Video[] = [];
	const seen = new Set<string>();
	for (const node of nodes) {
		const video = toVideo(node);
		if (!video || seen.has(video.videoId)) continue;
		seen.add(video.videoId);
		videos.push(video);
	}
	return videos;
}

async function getMusic(): Promise<Video[]> {
	// Left by earlier versions (AI label checks on the chart; Business's first list).
	for (const key of ['aiVideos', 'aiChannels', 'business']) {
		localStorage.removeItem(`materialious.trending.${key}`);
	}

	const innertube = await getInnertubeFor('VN', 'vi');
	let search = await innertube.search(MUSIC_QUERY, { type: 'video' });
	const nodes = [...search.results];
	const kept = () =>
		uniqueVideos(nodes).filter((video) => !MUSIC_SKIP_TITLE(video.title));
	// Most results are TikTok remixes: more pages until the tab is full.
	for (let page = 1; page < MUSIC_MAX_PAGES && kept().length < TAB_LIMIT.music; page++) {
		if (!search.has_continuation) break;
		search = await search.getContinuation();
		nodes.push(...search.results);
	}
	return kept();
}

type OutletQuery = {
	uploadDate: 'today' | 'week';
	order: 'newest' | 'popular';
	keepTitle: (title: string) => boolean;
	perOutlet?: number;
	/** Keep recordings of livestreams ("Streamed 3h ago"). */
	withStreams?: boolean;
};

/** An outlet's own videos from a search for its name; others' videos are dropped. */
async function getOutletVideos(
	innertube: Innertube,
	outlet: string,
	query: OutletQuery
): Promise<Video[]> {
	try {
		const search = await innertube.search(outlet, {
			type: 'video',
			upload_date: query.uploadDate,
			prioritize: query.order === 'popular' ? 'popularity' : 'relevance'
		});
		const own = uniqueVideos(search.results)
			.filter(
				(video) =>
					video.author.trim().toLowerCase() === outlet.toLowerCase() &&
					video.lengthSeconds > 60 &&
					query.keepTitle(video.title) &&
					(query.withStreams || !/streamed|trực tiếp/i.test(video.publishedText ?? ''))
			);
		if (query.order === 'newest') own.sort(newestFirst);
		return dropSameTitle(own).slice(0, query.perOutlet ?? PER_OUTLET);
	} catch (error) {
		console.warn('[Materialious] Trending outlet failed', outlet, error);
		return [];
	}
}

async function getFromOutlets(
	innertube: Innertube,
	outlets: string[],
	query: OutletQuery
): Promise<Video[]> {
	const perOutlet = await Promise.all(
		outlets.map((outlet) => getOutletVideos(innertube, outlet, query))
	);
	const videos = dropSameTitle(perOutlet.flat());
	return query.order === 'newest'
		? videos.sort(newestFirst)
		: videos.sort((a, b) => parseViews(b) - parseViews(a));
}

async function getNews(): Promise<Video[]> {
	return getFromOutlets(await getInnertubeFor('VN', 'vi'), NEWS_OUTLETS, {
		uploadDate: 'today',
		order: 'newest',
		keepTitle: (title) => !NEWS_SKIP_TITLE.test(title)
	});
}

async function getSports(): Promise<Video[]> {
	const innertube = await getInnertube();
	const search = await innertube.search(SPORTS_QUERY, {
		type: 'video',
		upload_date: 'week',
		prioritize: 'popularity'
	});
	const nodes = [...search.results];
	if (uniqueVideos(nodes).length < TAB_LIMIT.sports && search.has_continuation) {
		nodes.push(...(await search.getContinuation()).results);
	}
	return uniqueVideos(nodes);
}

const sessions = new Map<string, Promise<Innertube>>();

/**
 * A session for a fixed region and language. News needs Vietnamese: with the
 * app's default (English) session YouTube auto-translates the titles, and the
 * title filters no longer match.
 */
function getInnertubeFor(location: string, lang: string): Promise<Innertube> {
	const key = `${location}:${lang}`;
	let session = sessions.get(key);
	if (!session) {
		session = Innertube.create({
			fetch: fetch,
			cache: new UniversalCache(true),
			location,
			lang,
			user_agent: USER_AGENT
		});
		session.catch(() => sessions.delete(key));
		sessions.set(key, session);
	}
	return session;
}

// Finance: the newest videos (last 24 hours) first, then this week's most viewed.
const FINANCE_NEWEST = 8;

async function getFinance(): Promise<Video[]> {
	const innertube = await getInnertubeFor('US', 'en');
	const keepTitle = (title: string) => FINANCE_TOPIC.test(title);
	const withStreams = true;
	const [newest, popular] = await Promise.all([
		getFromOutlets(innertube, FINANCE_OUTLETS, {
			uploadDate: 'today',
			order: 'newest',
			keepTitle,
			withStreams
		}),
		getFromOutlets(innertube, FINANCE_OUTLETS, {
			uploadDate: 'week',
			order: 'popular',
			keepTitle,
			withStreams,
			// Enough for 12 after the newest ones are taken out.
			perOutlet: 3
		})
	]);
	const first = newest.slice(0, FINANCE_NEWEST);
	const shown = new Set(first.map((video) => video.videoId));
	// Fewer than 8 new videos: the most viewed fill the rest of the tab.
	return [...first, ...popular.filter((video) => !shown.has(video.videoId))];
}

async function searchBusiness(innertube: Innertube, query: string): Promise<Video[]> {
	try {
		let search = await innertube.search(query, {
			type: 'video',
			upload_date: 'year',
			prioritize: 'popularity'
		});
		const nodes = [...search.results];
		for (let page = 1; page < BUSINESS_PAGES && search.has_continuation; page++) {
			search = await search.getContinuation();
			nodes.push(...search.results);
		}
		return uniqueVideos(nodes);
	} catch (error) {
		console.warn('[Materialious] Trending business search failed', query, error);
		return [];
	}
}

async function getBusiness(): Promise<Video[]> {
	const english = await getInnertubeFor('US', 'en');
	const pages = await Promise.all(
		BUSINESS_QUERIES_EN.map((query) => searchBusiness(english, query))
	);
	const byId = new Map<string, Video>();
	for (const video of pages.flat()) {
		if (
			byId.has(video.videoId) ||
			video.lengthSeconds <= 60 ||
			parseViews(video) <= BUSINESS_MIN_VIEWS ||
			/streamed|trực tiếp/i.test(video.publishedText ?? '') ||
			!isBusinessTopic(video.title) ||
			!isEnglishOrVietnamese(video.title)
		) {
			continue;
		}
		byId.set(video.videoId, video);
	}
	return [...byId.values()].sort((a, b) => parseViews(b) - parseViews(a));
}

async function getKaraoke(): Promise<Video[]> {
	const innertube = await getInnertubeFor('VN', 'vi');
	const pages = await Promise.all(
		KARAOKE_QUERIES.map((query) =>
			innertube
				.search(query, { type: 'video' })
				.then(async (search) => {
					const nodes = [...search.results];
					if (search.has_continuation) {
						nodes.push(...(await search.getContinuation()).results);
					}
					return uniqueVideos(nodes);
				})
				.catch((error) => {
					console.warn('[Materialious] Trending karaoke search failed', query, error);
					return [] as Video[];
				})
		)
	);

	// Ranked by place in each search: near the top of several searches ranks highest.
	const score = new Map<string, number>();
	const byId = new Map<string, Video>();
	for (const page of pages) {
		page.forEach((video, index) => {
			score.set(video.videoId, (score.get(video.videoId) ?? 0) + 1 / (index + 5));
			byId.set(video.videoId, video);
		});
	}
	const ranked = [...byId.values()].sort(
		(a, b) => (score.get(b.videoId) ?? 0) - (score.get(a.videoId) ?? 0)
	);

	const videos: Video[] = [];
	const perChannel = new Map<string, number>();
	for (const video of ranked) {
		// A sung-along song: Vietnamese title, normal song length, no kids' or school songs.
		if (
			!/karaoke/i.test(video.title) ||
			!VIETNAMESE_LETTERS.test(video.title) ||
			// A sing-along track, not a vlog or a foreign song that mentions karaoke.
			!/tone|beat|song ca|nhạc sống/i.test(video.title) ||
			/#shorts|thiếu nhi|lớp \d/i.test(video.title) ||
			video.lengthSeconds < 90 ||
			video.lengthSeconds > 900
		) {
			continue;
		}
		const channel = video.authorId || video.author;
		const count = perChannel.get(channel) ?? 0;
		if (count >= KARAOKE_PER_CHANNEL) continue;
		perChannel.set(channel, count + 1);
		videos.push(video);
	}
	return videos;
}

const SOURCES: Record<TrendingCategory, () => Promise<Video[]>> = {
	news: getNews,
	finance: getFinance,
	business: getBusiness,
	music: getMusic,
	karaoke: getKaraoke,
	sports: getSports
};

// Tabs searched again once a day rather than every 10 minutes. Their list is kept
// across app restarts, so the same videos show all day.
const DAILY: TrendingCategory[] = ['business', 'music'];

function today(): string {
	const now = new Date();
	return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

// Raise when a tab's search changes, so the new search runs at once instead of tomorrow.
const DAILY_VERSION = 2;

function dailyKey(category: TrendingCategory): string {
	return `materialious.trending.${category}.v${DAILY_VERSION}`;
}

function readDaily(category: TrendingCategory): Video[] | undefined {
	try {
		const saved = JSON.parse(localStorage.getItem(dailyKey(category)) ?? 'null');
		return saved?.day === today() && Array.isArray(saved.videos) ? saved.videos : undefined;
	} catch {
		return undefined;
	}
}

function saveDaily(category: TrendingCategory, videos: Video[]) {
	try {
		localStorage.setItem(dailyKey(category), JSON.stringify({ day: today(), videos }));
	} catch {
		// Storage full or unavailable: the list is searched again next time.
	}
}

async function getTabVideos(category: TrendingCategory): Promise<Video[]> {
	if (DAILY.includes(category)) {
		const saved = readDaily(category);
		if (saved) return saved;
	} else {
		const cached = cache.get(category);
		if (cached && Date.now() - cached.at < CACHE_MS) return cached.videos;
	}

	const all = await SOURCES[category]();
	const maxAgeDays = MAX_AGE_DAYS[category];
	const videos =
		maxAgeDays === undefined ? all : all.filter((video) => isRecent(video, maxAgeDays));

	if (DAILY.includes(category)) {
		// An empty result (offline, YouTube refused) is not kept for the day.
		if (videos.length > 0) saveDaily(category, videos.slice(0, TAB_LIMIT[category]));
	} else {
		cache.set(category, { at: Date.now(), videos });
	}
	return videos;
}

export async function getTrendingYTjs(category: TrendingCategory): Promise<Video[]> {
	const videos = await getTabVideos(category);
	return videos.slice(0, TAB_LIMIT[category]);
}
