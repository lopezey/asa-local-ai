import { test } from "node:test";
import assert from "node:assert/strict";
import {
  needsWebSearch,
  topicWords,
  parseRssItems,
  parseSteamNews,
  pickSteamApp,
  formatSearchContext,
  wantsNews,
  sortNewestFirst
} from "../src/search.ts";

test("search triggers on news, updates and release questions but not small talk", () => {
  for (const q of [
    "is there any new deadlock news?",
    "when does gta 6 come out",
    "did the new update drop yet",
    "whats the latest valorant patch",
    "who won the game last night",
    "is silksong out yet"
  ]) assert.equal(needsWebSearch(q), true, q);
  for (const q of ["yo how are you", "asuka or rei", "i updated my pc lol", "good morning asa"]) {
    assert.equal(needsWebSearch(q), false, q);
  }
});

test("news questions are told apart from general ones", () => {
  assert.equal(wantsNews("is there any new deadlock news?"), true);
  assert.equal(wantsNews("latest valorant patch"), true);
  assert.equal(wantsNews("who is the ceo of valve"), false);
});

test("topic words drop the filler around the subject", () => {
  assert.equal(topicWords("is there any new deadlock news?"), "deadlock");
  assert.equal(topicWords("yo asa whats the latest valorant patch notes"), "valorant patch notes");
  assert.equal(topicWords("when does gta 6 come out"), "gta 6");
});

test("RSS items come back with title, link, text and date", () => {
  const xml = `<?xml version="1.0"?><rss><channel><title>feed</title>
    <item><title>Deadlock gives coal to toxic players - PC Gamer</title><link>https://news.example/a</link>
      <pubDate>Mon, 15 Dec 2026 18:00:00 GMT</pubDate>
      <description>&lt;a href="https://x"&gt;Deadlock gives coal&lt;/a&gt;&amp;nbsp;&lt;font&gt;PC Gamer&lt;/font&gt;</description></item>
    <item><title><![CDATA[GTA 6 & Vice City]]></title><link>https://example.com/gta</link>
      <description>Grand Theft Auto VI will now release on Thursday, November 19, 2026.</description></item>
  </channel></rss>`;
  const items = parseRssItems(xml, 5);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, "Deadlock gives coal to toxic players - PC Gamer");
  assert.equal(items[0].url, "https://news.example/a");
  assert.equal(items[0].date, "2026-12-15");
  assert.equal(items[0].snippet, "Deadlock gives coal PC Gamer");
  assert.equal(items[1].title, "GTA 6 & Vice City");
  assert.match(items[1].snippet, /November 19, 2026/);
  assert.equal(parseRssItems(xml, 1).length, 1);
});

test("Steam news is cleaned of HTML, BBCode and image placeholders", () => {
  const json = {
    appnews: {
      newsitems: [
        {
          title: "Holiday update",
          url: "https://steam.example/1",
          date: Date.UTC(2026, 11, 15) / 1000,
          contents: "{STEAM_CLAN_LOC_IMAGE}/1/abc.png [b]New[/b] <a href=\"x\">heroes</a> and   snow https://x.y/z"
        }
      ]
    }
  };
  const [item] = parseSteamNews(json, 3);
  assert.equal(item.title, "Holiday update");
  assert.equal(item.date, "2026-12-15");
  assert.equal(item.snippet, "New heroes and snow");
});

test("a Steam game is only used when the question names it", () => {
  const store = { items: [{ name: "Deadlock", id: 1422450 }, { name: "Deadlock: The Board Game", id: 9 }] };
  assert.deepEqual(pickSteamApp(store, "is there any new deadlock news?"), { id: 1422450, name: "Deadlock" });
  assert.equal(pickSteamApp({ items: [{ name: "Grand Theft Auto V", id: 271590 }] }, "gta 6 news"), null);
  assert.equal(pickSteamApp({ items: [] }, "deadlock news"), null);
});

test("search context shows dates and today's date", () => {
  assert.equal(formatSearchContext([]), "");
  const ctx = formatSearchContext(
    [{ title: "Deadlock Christmas update", url: "https://x", snippet: "coal for toxic players", date: "2026-12-15" }],
    new Date(Date.UTC(2026, 11, 17))
  );
  assert.match(ctx, /Today is 2026-12-17/);
  assert.match(ctx, /\(2026-12-15\) Deadlock Christmas update/);
});

test("dated results sort newest first, undated ones go last", () => {
  const sorted = sortNewestFirst([
    { title: "undated", url: "u", snippet: "" },
    { title: "old", url: "o", snippet: "", date: "2026-11-01" },
    { title: "new", url: "n", snippet: "", date: "2026-12-15" }
  ]);
  assert.deepEqual(sorted.map(r => r.title), ["new", "old", "undated"]);
});
