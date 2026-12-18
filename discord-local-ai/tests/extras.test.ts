import { test } from "node:test";
import assert from "node:assert/strict";
import { computeWrapped, formatWrapped, monthPeriod, yearPeriod, dueRecaps } from "../src/wrapped.ts";
import { pickRound, scoreRound, guessable, leaderboard } from "../src/whosaid.ts";
import { parseIni, disksFromIni, parityFromIni, containerFromDocker, diffAlerts, newAlertMemory, asksAboutServer, describeSnapshot, type Snapshot } from "../src/butler.ts";
import { parseLinks, pickAttachments } from "../src/telegram.ts";
import type { CorpusEntry } from "../src/corpus.ts";
import { ReactionLog, scanChannelReactions, type ReactableMessage } from "../src/reactlog.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const day = (y: number, m: number, d: number, h = 15) => new Date(y, m - 1, d, h).getTime();
let n = 0;
const msg = (authorId: string, text: string, ts: number, reactions?: Record<string, number>): CorpusEntry => ({ id: String(++n), channelId: "c1", authorId, ts, text, reactions });

function sampleChat(): CorpusEntry[] {
  const out: CorpusEntry[] = [];
  for (let i = 0; i < 30; i++) out.push(msg("a", `bro that ranked match was cooked fr number ${i}`, day(2025, 11, 2 + (i % 20))));
  for (let i = 0; i < 22; i++) out.push(msg("b", `this is a much longer message about deadlock builds and why silver is underrated honestly ${i}`, day(2025, 11, 3, 2)));
  for (let i = 0; i < 6; i++) out.push(msg("c", `ok ok ${i}`, day(2025, 11, 4)));
  out.push(msg("a", "what's wrong witchu", day(2025, 11, 5), { "😭": 4, "123456789012345678": 1 }));
  out.push(msg("b", "outside the period", day(2025, 12, 5), { "😭": 9 }));
  return out;
}

test("wrapped counts people, words, reactions and awards inside the period only", () => {
  const s = computeWrapped(sampleChat(), monthPeriod(new Date(2025, 10, 15)));
  assert.equal(s.period.key, "2025-11");
  assert.equal(s.topPeople[0].userId, "a");
  assert.equal(s.messages, 59);
  assert.equal(s.mostReacted?.total, 5);
  assert.equal(s.topReactions[0].emoji, "😭");
  const titles = Object.fromEntries(s.awards.map(a => [a.title, a.userId]));
  assert.equal(titles["certified yapper"], "a");
  assert.equal(titles["3am menace"], "b");
  assert.equal(titles["most 😭'd at"], "a");
  assert.equal(titles["essay writer"], "b");
  const text = formatWrapped(s, id => ({ a: "Tlaloc", b: "tel aviv", c: "frank" })[id] || "?", { guildId: "g", roasts: { "certified yapper": "touch grass" } });
  assert.match(text, /asa wrapped: November 2025/);
  assert.match(text, /certified yapper\*\*: Tlaloc \(31 messages\) — touch grass/);
  assert.match(text, /<:e:123456789012345678>/);
  assert.ok(text.length < 2000);
});

test("wrapped keeps private-channel lines out of the quoted message and handles quiet periods", () => {
  const s = computeWrapped(sampleChat(), monthPeriod(new Date(2025, 10, 15)), { isPublic: () => false });
  assert.equal(s.mostReacted, undefined);
  assert.match(formatWrapped(computeWrapped([], yearPeriod(2023)), () => "?"), /not enough chat in 2023/);
});

test("recaps are due on the 1st after noon, and January also gets last year's", () => {
  assert.deepEqual(dueRecaps(new Date(2026, 0, 1, 9), []), []);
  assert.deepEqual(dueRecaps(new Date(2026, 0, 1, 13), []).map(p => p.key), ["2025-12", "2025"]);
  assert.deepEqual(dueRecaps(new Date(2026, 0, 1, 13), ["2025-12", "2025"]), []);
  assert.deepEqual(dueRecaps(new Date(2026, 4, 1, 12), []).map(p => p.key), ["2026-04"]);
  assert.deepEqual(dueRecaps(new Date(2026, 4, 2, 12), []), []);
});

test("who said it picks a fair line, includes the author, and scores the first right guess higher", () => {
  const chat = sampleChat();
  let i = 0;
  const rng = () => [0.1, 0.7, 0.3, 0.9, 0.5][i++ % 5];
  const round = pickRound(chat, { isMember: id => id !== "c", rng });
  assert.ok(round);
  assert.ok(round.choices.includes(round.quote.authorId));
  assert.ok(!round.choices.includes("c"), "people with under 10 lines or who left aren't choices");
  assert.ok(guessable(round.quote.text));
  assert.equal(pickRound(chat, { isMember: id => id === "a" }), null);
  const pts = scoreRound("a", [
    { userId: "b", choice: "c" },
    { userId: "x", choice: "a" },
    { userId: "y", choice: "a" },
    { userId: "a", choice: "a" }
  ]);
  assert.deepEqual([...pts.entries()], [["x", 2], ["y", 1]]);
  assert.match(leaderboard({ points: { x: 5, y: 2 }, rounds: 3, recent: [] }, id => id.toUpperCase()), /🥇 X: 5\n🥈 Y: 2/);
});

const disksIni = `["parity"]
name="parity"
device="sdb"
type="Parity"
status="DISK_OK"
temp="38"
numErrors="0"
["disk1"]
name="disk1"
device="sdc"
type="Data"
status="DISK_OK"
temp="*"
fsSize="1000000000"
fsFree="50000000"
numErrors="0"
["disk2"]
name="disk2"
device=""
status="DISK_NP"
`;

test("butler reads Unraid's disks.ini and var.ini", () => {
  const disks = disksFromIni(parseIni(disksIni));
  assert.deepEqual(disks.map(d => d.name), ["parity", "disk1"]);
  assert.equal(disks[0].temp, 38);
  assert.equal(disks[1].temp, null);
  const parity = parityFromIni(parseIni('NAME="Atlas"\nmdResyncPos="500"\nmdResyncSize="1000"\nmdResyncAction="check P"\nsbSyncErrs="0"')[""]);
  assert.deepEqual(parity, { running: true, action: "check P", progressPct: 50, lastErrors: 0 });
  assert.deepEqual(containerFromDocker({ Names: ["/plex"], State: "exited", Status: "Exited (137) 2 minutes ago" }), {
    name: "plex", state: "exited", status: "Exited (137) 2 minutes ago", exitCode: 137
  });
});

test("butler alerts once per problem: hot or full disks, crashes, parity finishing", () => {
  const base = (over: Partial<Snapshot> = {}): Snapshot => ({
    at: 0, serverName: "Atlas", sources: ["disks", "docker"],
    disks: disksFromIni(parseIni(disksIni)),
    parity: { running: true, action: "check P", progressPct: 99, lastErrors: 0 },
    containers: [containerFromDocker({ Names: ["/plex"], State: "running", Status: "Up 2 hours" })],
    ...over
  });
  const mem = newAlertMemory();
  const cfg = { hotC: 50, fullPct: 90 };
  const first = diffAlerts(undefined, base(), cfg, mem);
  assert.deepEqual(first, ["💾 disk1 is 95% full (47.7 GB left)"]);
  const hot = base({ disks: base().disks.map(d => (d.name === "parity" ? { ...d, temp: 53 } : d)) });
  assert.deepEqual(diffAlerts(base(), hot, cfg, mem), ["🌡️ parity is running hot: 53°C"]);
  assert.deepEqual(diffAlerts(hot, hot, cfg, mem), [], "no repeats while it stays hot");
  const later = base({
    parity: { running: false, action: "check P", progressPct: 0, lastErrors: 0 },
    containers: [containerFromDocker({ Names: ["/plex"], State: "exited", Status: "Exited (137) 1 second ago" })]
  });
  assert.deepEqual(diffAlerts(base(), later, cfg, mem), ["✅ parity check finished, 0 errors", "💥 plex crashed (exit code 137)"]);
  assert.match(describeSnapshot(later), /Container plex: exited/);
});

test("butler only steps in for questions about the server", () => {
  for (const s of ["is plex down?", "what's eating my ram", "how hot are the disks", "is atlas ok"]) assert.ok(asksAboutServer(s, "Atlas"), s);
  for (const s of ["is taiwan a country", "can i crack u", "who's the most chopped in here"]) assert.ok(!asksAboutServer(s, "Atlas"), s);
});

test("telegram links pair telegram ids with discord ids", () => {
  const links = parseLinks("123456789:222222222222222222, bad, 42:1");
  assert.deepEqual([...links.entries()], [[123456789, "222222222222222222"]]);
});

test("telegram picks voice notes and the biggest picture that fits", () => {
  const chat = { id: 1, type: "private" };
  assert.deepEqual(pickAttachments({ chat, voice: { file_id: "v", file_size: 20_000 } }), { voiceId: "v", photoId: undefined });
  assert.deepEqual(
    pickAttachments({ chat, photo: [{ file_id: "small", width: 90, height: 90 }, { file_id: "big", width: 1280, height: 960 }, { file_id: "huge", width: 4000, height: 3000, file_size: 30_000_000 }] }),
    { voiceId: undefined, photoId: "big" }
  );
  assert.equal(pickAttachments({ chat, document: { file_id: "d", mime_type: "image/png" } }).photoId, "d");
  assert.equal(pickAttachments({ chat, document: { file_id: "d", mime_type: "application/pdf" } }).photoId, undefined);
  assert.equal(pickAttachments({ chat, audio: { file_id: "a", mime_type: "audio/mpeg" } }).voiceId, undefined, "mp3 can't be decoded");
});

const discordMsg = (id: string, authorId: string, content: string, reactions: Record<string, number>, opts: { bot?: boolean; pics?: number; ts?: number } = {}): ReactableMessage => ({
  id, channelId: "c1", author: { id: authorId, bot: !!opts.bot }, content, createdTimestamp: opts.ts ?? day(2026, 8, 13, 18),
  attachments: { size: opts.pics ?? 0 },
  reactions: { cache: { values: () => Object.entries(reactions).map(([name, count]) => ({ emoji: { id: null, name }, count })) } }
});

test("the reaction log keeps picture posts, skips bots and opted-out people, and drops cleared reactions", () => {
  const log = new ReactionLog(join(mkdtempSync(join(tmpdir(), "asa-react-")), "reactions.json"));
  log.record(discordMsg("1", "tel", "", { "😭": 3 }, { pics: 1 }));
  log.record(discordMsg("2", "tel", "i got too much free time", { "😭": 2 }));
  log.record(discordMsg("3", "grok", "roast", { "😭": 9 }, { bot: true }));
  log.record(discordMsg("4", "quiet", "hi", { "👍": 5 }), id => id === "quiet");
  assert.deepEqual(log.all().map(m => m.id).sort(), ["1", "2"]);
  assert.equal(log.all().find(m => m.id === "1")!.media, true);
  log.record(discordMsg("2", "tel", "i got too much free time", {}));
  assert.deepEqual(log.all().map(m => m.id), ["1"]);
  log.flush();
});

test("wrapped crowns a picture with more reactions than any text message", () => {
  const log = new ReactionLog(join(mkdtempSync(join(tmpdir(), "asa-react-")), "reactions.json"));
  log.record(discordMsg("pic", "tel", "", { "😭": 3 }, { pics: 1, ts: day(2025, 11, 9) }));
  log.record(discordMsg("txt", "tel", "i got too much free time", { "😭": 2, "🥀": 0 }, { ts: day(2025, 11, 9) }));
  const s = computeWrapped(sampleChat(), monthPeriod(new Date(2025, 10, 15)), { reacted: log.all() });
  assert.equal(s.mostReacted?.entry.id, "pic");
  assert.equal(s.mostReacted?.total, 3);
  // The corpus's own reactions are ignored when the log is used, so nothing counts twice.
  assert.deepEqual(s.topReactions, [{ emoji: "😭", count: 5 }]);
  assert.match(formatWrapped(s, () => "tel aviv"), /most reacted message\*\* \(3 reactions\)\n> 📷 \*a picture\*/);
});

test("the history pass reads a channel once and resumes where it stopped", async () => {
  const log = new ReactionLog(join(mkdtempSync(join(tmpdir(), "asa-react-")), "reactions.json"));
  const all = Array.from({ length: 150 }, (_, i) => discordMsg(String(1000 + i), "a", `m${i}`, i % 50 === 0 ? { "😭": 1 } : {}));
  let calls = 0;
  const channel = {
    id: "c1",
    messages: {
      fetch: async (o: { limit: number; before?: string }) => {
        calls++;
        const older = all.filter(m => !o.before || BigInt(m.id) < BigInt(o.before)).slice(-o.limit).reverse();
        return { values: () => older };
      }
    }
  };
  assert.equal(await scanChannelReactions(channel, log), 150);
  assert.equal(log.size, 3);
  assert.ok(log.isScanned("c1"));
  assert.equal(await scanChannelReactions(channel, log), 0, "a finished channel isn't read again");
  assert.equal(calls, 2);
});
