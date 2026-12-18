/**
 * Web search from sources that accept requests from bots: Bing's RSS results,
 * Google News RSS, Wikipedia's API and Steam's store search and news feed
 * (patch notes for games). DuckDuckGo started answering the bot with a bot
 * check instead of results, so it is no longer used.
 */
import type { SearchResult } from "./media.ts";

const UA = { "User-Agent": "AsaDiscordBot/1.0 (personal Discord bot)" };

const SEARCH_TRIGGER =
  /\b(?:search(?:\s+for|\s+up)?|look\s+up|google|fact[- ]?check|latest|breaking|news|patch\s+notes|release\s+date|price\s+of|how\s+much\s+(?:is|does|are)|who\s+won|score\s+of|standings|weather\s+in|stock\s+price|current\s+(?:price|champion|president|ceo|version|meta)|right\s+now|today'?s|2025|2026|2027)\b/i;
const RELEASE_TRIGGER =
  /\b(?:(?:new|latest|next|recent)\s+(?:update|patch|season|hero|map|agent|trailer|episode|chapter|dlc|expansion|character)s?|(?:come|coming|came)\s+out|out\s+yet|drop(?:ped)?\s+yet)\b/i;
const TOPIC_TRIGGER =
  /\b(?:who(?:'?s|s|\s+is|\s+are)|what(?:'?s|s|\s+is|\s+are)|which|tell\s+me\s+about)\s+(?:ur|your|the|a|an)?\s*(?:fav(?:orite)?|best|worst|strongest|meta|all|every)?\s*[\w\s'-]{1,40}?\b(?:character|hero|heroes|agent|champion|boss|villain|roster|cast|abilities|kit|build|tier\s+list|lore|ending|season|episode|movie|show|anime|manga|game|franchise|album|song)s?\b/i;
const NEWS_WORDS =
  /\b(?:news|latest|new|updates?|patch(?:es)?|season|released?|announce\w*|leak\w*|drop(?:ped)?|(?:come|came|coming)\s+out|out\s+yet|today|this\s+week|right\s+now|breaking|who\s+won)\b/i;

const FILLER = new Set(
  ("is there any new news latest update updates whats what the a an of on about for to in me us you u ur yo hey hi bro asa " +
    "pls please can could would will does do did when where how why who tell know heard happened happening recent recently " +
    "today now right yet come came coming out drop dropped some info information anything thing things it this that be been " +
    "are was were i my we our just so like lol lmao search look up google")
    .split(" ")
);

export function needsWebSearch(text: string): boolean {
  if (process.env.WEB_SEARCH === "false") return false;
  if (!text || text.length < 6) return false;
  return SEARCH_TRIGGER.test(text) || RELEASE_TRIGGER.test(text) || TOPIC_TRIGGER.test(text);
}

export function wantsNews(text: string): boolean {
  return NEWS_WORDS.test(text);
}

export function cleanSearchQuery(text: string): string {
  const searchCmd = text.match(/\b(?:search(?:\s+for|\s+up)?|look\s+up|google|fact[- ]?check)\s+([^?!.\n]+)/i);
  if (searchCmd) return searchCmd[1].trim().slice(0, 140);
  const favMatch = text.match(/\b(?:who(?:'?s|s|\s+is)|what(?:'?s|s|\s+is)|which\s+is)\s+(?:ur|your)\s+(?:fav(?:orite)?|top|best)\s+([^?!.\n]+)/i);
  if (favMatch) return favMatch[1].trim().slice(0, 140);
  return text
    .replace(/^(?:hey|yo|bro|ok|okay)?\s*(?:can\s+you\s+|could\s+you\s+|please\s+)?(?:tell\s+me)\s+/i, "")
    .replace(/[?!.]+$/g, "")
    .trim()
    .slice(0, 140);
}

/** The subject of a question, for feeds that match keywords rather than sentences. */
export function topicWords(text: string): string {
  return (text.toLowerCase().match(/[a-z0-9']+/g) || [])
    .map(w => w.replace(/'/g, ""))
    .filter(w => w && !FILLER.has(w))
    .join(" ");
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function plainText(raw: string): string {
  return decodeEntities(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"))
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;| /g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isoDate(value: string | number | undefined): string | undefined {
  if (value === undefined || value === "") return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

export function parseRssItems(xml: string, limit = 4): SearchResult[] {
  const out: SearchResult[] = [];
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    if (out.length >= limit) break;
    const tag = (name: string) => m[1].match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"))?.[1] ?? "";
    const title = plainText(tag("title"));
    const url = plainText(tag("link"));
    if (!title || !url) continue;
    out.push({ title, url, snippet: plainText(tag("description")).slice(0, 260), date: isoDate(plainText(tag("pubDate"))) });
  }
  return out;
}

interface SteamNewsJson {
  appnews?: { newsitems?: { title?: string; url?: string; date?: number; contents?: string }[] };
}

export function parseSteamNews(json: SteamNewsJson, limit = 2): SearchResult[] {
  const out: SearchResult[] = [];
  for (const n of json.appnews?.newsitems || []) {
    if (out.length >= limit) break;
    if (!n.title || !n.url) continue;
    const snippet = plainText(
      (n.contents || "")
        .replace(/\{STEAM_CLAN_LOC_IMAGE\}\S*/g, " ")
        .replace(/\[\/?[a-z0-9*]+(?:=[^\]]*)?\]/gi, " ")
        .replace(/https?:\/\/\S+/g, " ")
    ).slice(0, 300);
    out.push({ title: n.title, url: n.url, snippet, date: n.date ? isoDate(n.date * 1000) : undefined });
  }
  return out;
}

function norm(text: string): string {
  return " " + text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " ";
}

/** The Steam game a question is about, only if the question actually names it. */
export function pickSteamApp(store: { items?: { name?: string; id?: number }[] }, query: string): { id: number; name: string } | null {
  const q = norm(query);
  for (const item of (store.items || []).slice(0, 3)) {
    if (!item.name || !item.id) continue;
    const name = norm(item.name).trim();
    if (name.length >= 3 && q.includes(" " + name + " ")) return { id: item.id, name: item.name };
  }
  return null;
}

async function getText(url: string, signal: AbortSignal): Promise<string> {
  const r = await fetch(url, { headers: UA, signal });
  if (!r.ok) throw Error("HTTP " + r.status);
  return r.text();
}

interface SteamHit {
  app: string | null;
  developer: string;
  items: SearchResult[];
}

async function steamNews(topic: string, query: string, signal: AbortSignal): Promise<SteamHit> {
  const none: SteamHit = { app: null, developer: "", items: [] };
  if (!topic) return none;
  const store = JSON.parse(await getText("https://store.steampowered.com/api/storesearch/?l=english&cc=US&term=" + encodeURIComponent(topic), signal));
  const app = pickSteamApp(store, query);
  if (!app) return none;
  const [news, details] = await Promise.all([
    getText(`https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${app.id}&count=3&maxlength=500&format=json`, signal).then(JSON.parse),
    getText(`https://store.steampowered.com/api/appdetails?appids=${app.id}&filters=developers`, signal)
      .then(JSON.parse)
      .catch(() => ({}))
  ]);
  const developer = String(details?.[app.id]?.data?.developers?.[0] || "");
  return { app: app.name, developer, items: parseSteamNews(news, 2) };
}

async function googleNews(topic: string, signal: AbortSignal): Promise<SearchResult[]> {
  const xml = await getText(
    "https://news.google.com/rss/search?hl=en-US&gl=US&ceid=US:en&q=" + encodeURIComponent(topic + " when:30d"),
    signal
  );
  // Google News links are long redirect URLs; the title already names the outlet.
  return parseRssItems(xml, 3).map(r => ({ ...r, url: "", snippet: "" }));
}

async function bing(query: string, signal: AbortSignal): Promise<SearchResult[]> {
  const items = parseRssItems(await getText("https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query), signal), 4);
  // Bing's pubDate is when it last crawled the page, not when it was published: misleading, so dropped.
  return items.map(r => ({ ...r, date: undefined }));
}

/** Dated results newest first, then undated ones in their original order. */
export function sortNewestFirst(results: SearchResult[]): SearchResult[] {
  const dated = results.filter(r => r.date).sort((a, b) => (a.date! < b.date! ? 1 : a.date! > b.date! ? -1 : 0));
  return [...dated, ...results.filter(r => !r.date)];
}

async function wikipedia(query: string, signal: AbortSignal): Promise<SearchResult[]> {
  const data = JSON.parse(
    await getText(
      "https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=2&srsearch=" + encodeURIComponent(query),
      signal
    )
  ) as { query?: { search?: { title: string; snippet: string }[] } };
  return (data.query?.search || []).map(s => ({
    title: s.title,
    url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(s.title.replace(/ /g, "_")),
    snippet: plainText(s.snippet)
  }));
}

function extractReadableText(html: string, maxChars = 2400): string {
  const body =
    html.match(/<div[^>]+id="mw-content-text"[^>]*>([\s\S]*?)<\/div>\s*(?:<div[^>]+class="printfooter"|<div[^>]+id="catlinks"|<\/main>)/i)?.[1] ||
    html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ||
    html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ||
    html;
  const clean = body
    .replace(/<(script|style|noscript|nav|header|footer|aside|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(clean).replace(/\s+/g, " ").trim().slice(0, maxChars);
}

function findMatchingWikiSubpage(html: string, baseUrl: string, query: string): string | null {
  const wanted = new Set((query.toLowerCase().match(/[a-z]{3,}/g) || []));
  if (wanted.has("character") || wanted.has("characters")) {
    wanted.add("heroes");
    wanted.add("agents");
    wanted.add("champions");
    wanted.add("cast");
  }
  const base = new URL(baseUrl);
  for (const m of html.matchAll(/<a\b[^>]*href="([^"#?]+)"[^>]*>([^<]{2,40})<\/a>/gi)) {
    const label = m[2].trim().toLowerCase();
    if (!wanted.has(label)) continue;
    try {
      const target = new URL(m[1], base);
      if (target.origin === base.origin && target.pathname !== "/") return target.href;
    } catch {
      // Ignore malformed links.
    }
  }
  return null;
}

const BROWSER_UA = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml"
};

async function getPageHtml(url: string, signal: AbortSignal): Promise<string> {
  const r = await fetch(url, { headers: BROWSER_UA, signal });
  if (!r.ok) throw Error(`HTTP ${r.status}`);
  return r.text();
}

async function enrichTopResult(results: SearchResult[], query: string, signal: AbortSignal): Promise<void> {
  const ordered = [
    ...results.filter(r => /(?:wikipedia\.org|fandom\.com|wiki\.gg|liquipedia\.net|\.wiki\b)/i.test(r.url)),
    ...results.filter(r => !/(?:wikipedia\.org|fandom\.com|wiki\.gg|liquipedia\.net|\.wiki\b)/i.test(r.url))
  ].slice(0, 3);
  for (const pick of ordered) {
    if (!pick?.url) continue;
    try {
      const fetchSig = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      let html = await getPageHtml(pick.url, fetchSig);
      let targetUrl = pick.url;
      if (new URL(pick.url).pathname === "/") {
        const sub = findMatchingWikiSubpage(html, pick.url, query);
        if (sub) {
          html = await getPageHtml(sub, fetchSig);
          targetUrl = sub;
        }
      }
      const excerpt = extractReadableText(html, 3600);
      if (excerpt.length > pick.snippet.length + 80) {
        pick.url = targetUrl;
        pick.snippet = excerpt;
        return;
      }
    } catch {
      // Try the next search result if this site blocked or timed out.
    }
  }
}

export async function webSearch(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const q = cleanSearchQuery(query);
  if (!q) return [];
  const timeout = AbortSignal.timeout(6000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const topic = topicWords(q);
  const news = wantsNews(q);
  const safe = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback);

  let results: SearchResult[];
  if (news) {
    const steam = await safe(steamNews(topic, q, sig), { app: null, developer: "", items: [] });
    // A bare game name like "deadlock" is ambiguous in the news ("breaks the deadlock"); add the studio.
    const appWords = new Set(norm(steam.app || "").trim().split(" "));
    const rest = topic.split(" ").filter(w => !appWords.has(w)).join(" ");
    const newsQuery = steam.app ? `${steam.app} ${steam.developer} ${rest}`.replace(/\s+/g, " ").trim() : topic || q;
    // Bing needs the full question unless a game was found ("won last world cup" alone returns dictionaries).
    const webQuery = steam.app ? newsQuery : q.replace(/\bwhat'?s\b/gi, "what is");
    const [gnews, web] = await Promise.all([safe(googleNews(newsQuery, sig), []), safe(bing(webQuery, sig), [])]);
    results = [...sortNewestFirst([...steam.items, ...gnews]), ...web.slice(0, 2)];
  } else {
    // "whats" makes Bing return WhatsApp.
    results = await safe(bing(q.replace(/\bwhat'?s\b/gi, "what is"), sig), []);
    if (results.length) await enrichTopResult(results, q, sig);
  }
  if (!results.length) results = await safe(wikipedia(topic || q, sig), []);

  const seen = new Set<string>();
  return results
    .filter(r => {
      // Google News appends " - Outlet" to titles; compare without it.
      const key = norm(r.title.replace(/\s+-\s+[^-]{2,40}$/, ""));
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 6);
}

export function formatSearchContext(results: SearchResult[], now = new Date()): string {
  if (!results.length) return "";
  const lines = results
    .map((r, i) => `[${i + 1}] ${r.date ? `(${r.date}) ` : ""}${r.title}${r.url ? ` (${r.url})` : ""}${r.snippet ? ": " + r.snippet : ""}`)
    .join("\n");
  return (
    `\nLive web search results. Today is ${now.toISOString().slice(0, 10)}. Use these current facts naturally in your own casual voice, ` +
    "Dated results are newest first and the newest one wins. Anything dated or scheduled before today has already happened or already come out. " +
    "Only include a link if they asked for a link/source, and never dump raw markdown lists for simple facts. Spell character and proper names as written in the results. " +
    "If these results don't actually answer the question, say you couldn't find anything on it instead of guessing:\n" +
    lines
  );
}
