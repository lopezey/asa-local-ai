import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Corpus, backfillChannel, stripCopiedLines, allLinesCopied, overusedWords, reusedWords, type FetchableChannel, type FetchableMessage } from "../src/corpus.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 17);

function tempCorpus(opts: { maxAgeDays?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "asa-corpus-"));
  const file = join(dir, "corpus.json");
  return { dir, file, corpus: new Corpus(file, { maxAgeDays: opts.maxAgeDays ?? 0, saveDelayMs: 0 }) };
}

function entry(id: string, text: string, authorId = "u1", ts = NOW - DAY) {
  return { id, channelId: "c1", authorId, ts, text };
}

test("corpus keeps clean human lines and rejects junk, duplicates and links", () => {
  const { dir, corpus } = tempCorpus();
  try {
    assert.equal(corpus.add(entry("1", "bro the ranked queue is actually cooked tonight")), true);
    assert.equal(corpus.add(entry("1", "bro the ranked queue is actually cooked tonight")), false, "same id twice");
    assert.equal(corpus.add(entry("2", "lol")), false, "too short");
    assert.equal(corpus.add(entry("3", "check this https://example.com/clip it's wild")), false, "links");
    assert.equal(corpus.add(entry("4", "/style action:scan")), false, "commands");
    assert.equal(corpus.size, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("search returns lines about the same topic first", () => {
  const { dir, corpus } = tempCorpus();
  try {
    corpus.add(entry("1", "valorant ranked is so cooked i lost 4 in a row", "u1"));
    corpus.add(entry("2", "who wants pizza tonight im starving fr", "u2"));
    corpus.add(entry("3", "jett players in ranked be like dash into 5 people", "u3"));
    corpus.add(entry("4", "my cat knocked my coffee off the desk again", "u4"));
    const hits = corpus.search("anyone down for ranked valorant", 2, { now: NOW, fill: false });
    assert.equal(hits.length, 2);
    assert.match(hits[0], /valorant ranked/);
    assert.match(hits[1], /ranked/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("search fills with other real lines when nothing matches, and never echoes the query", () => {
  const { dir, corpus } = tempCorpus();
  try {
    corpus.add(entry("1", "who wants pizza tonight im starving fr", "u1"));
    corpus.add(entry("2", "my cat knocked my coffee off the desk again", "u2"));
    corpus.add(entry("3", "that movie was mid ngl the trailer lied", "u3"));
    const hits = corpus.search("zzz qqq", 2, { now: NOW });
    assert.equal(hits.length, 2);
    const echo = corpus.search("who wants pizza tonight im starving fr", 5, { now: NOW, fill: false });
    assert.ok(!echo.includes("who wants pizza tonight im starving fr"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one person can't fill every example slot", () => {
  const { dir, corpus } = tempCorpus();
  try {
    for (let i = 0; i < 6; i++) corpus.add(entry("a" + i, `ranked grind session number ${i} lets go`, "loud"));
    corpus.add(entry("b1", "ranked is pain but we ball", "quiet"));
    const hits = corpus.search("ranked grind", 10, { now: NOW, fill: false });
    assert.ok(hits.includes("ranked is pain but we ball"));
    assert.ok(hits.length <= 4, "at most 3 from one author plus the other author");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("old messages are skipped when an age limit is set", () => {
  const { dir, corpus } = tempCorpus({ maxAgeDays: 30 });
  try {
    corpus.add(entry("old", "ranked was so fun back in the day", "u1", NOW - 90 * DAY));
    corpus.add(entry("new", "ranked is so cooked this week", "u2", NOW - 2 * DAY));
    assert.deepEqual(corpus.search("ranked", 5, { now: NOW, fill: false }), ["ranked is so cooked this week"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deleting, editing and opting out remove lines from search", () => {
  const { dir, corpus } = tempCorpus();
  try {
    corpus.add(entry("1", "ranked tonight anyone or nah", "u1"));
    corpus.add(entry("2", "ranked again? my wrists hurt", "u2"));
    assert.equal(corpus.remove("1"), true);
    assert.deepEqual(corpus.search("ranked", 5, { now: NOW, fill: false }), ["ranked again? my wrists hurt"]);

    assert.equal(corpus.update("2", "ranked again? sure why not"), true);
    assert.deepEqual(corpus.search("ranked", 5, { now: NOW, fill: false }), ["ranked again? sure why not"]);

    assert.equal(corpus.optOut("u2"), 1);
    assert.equal(corpus.add(entry("3", "ranked later tonight then", "u2")), false, "opted-out users aren't collected");
    assert.deepEqual(corpus.search("ranked", 5, { now: NOW, fill: false }), []);
    corpus.optIn("u2");
    assert.equal(corpus.add(entry("4", "ok im back for ranked", "u2")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("corpus persists lines, opt-outs and scan progress", () => {
  const { dir, file, corpus } = tempCorpus();
  try {
    corpus.add(entry("1", "ranked tonight anyone or nah", "u1"));
    corpus.optOut("u9");
    corpus.setProgress("c1", { oldestId: "100", newestId: "200", complete: true });
    corpus.flush();
    const again = new Corpus(file, { maxAgeDays: 0, saveDelayMs: 0 });
    assert.equal(again.size, 1);
    assert.equal(again.isOptedOut("u9"), true);
    assert.deepEqual(again.progress("c1"), { oldestId: "100", newestId: "200", complete: true });
    assert.deepEqual(again.search("ranked", 5, { now: NOW, fill: false }), ["ranked tonight anyone or nah"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prompt section frames lines as style reference only", () => {
  const { dir, corpus } = tempCorpus();
  try {
    assert.equal(corpus.promptSection("ranked", { now: NOW }), "");
    corpus.add(entry("1", "ranked tonight anyone or nah", "u1"));
    corpus.add(entry("2", "ranked again? my wrists hurt", "u2"));
    corpus.add(entry("3", "jett mains in ranked are a menace", "u3"));
    const section = corpus.promptSection("ranked", { now: NOW });
    assert.match(section, /ranked tonight anyone or nah/);
    assert.match(section, /never quote/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fakeChannel(total: number): FetchableChannel & { calls: string[] } {
  // Snowflake-like ids: higher id = newer message.
  const all: FetchableMessage[] = [];
  for (let i = 1; i <= total; i++) {
    all.push({
      id: String(1000 + i),
      author: { id: "u" + (i % 3), bot: i % 10 === 0 },
      system: false,
      content: `message number ${i} about ranked games tonight`,
      createdTimestamp: NOW - (total - i) * 60_000
    });
  }
  const calls: string[] = [];
  return {
    id: "c1",
    calls,
    messages: {
      async fetch(o: { limit: number; before?: string; after?: string }) {
        calls.push(o.before ? "before:" + o.before : o.after ? "after:" + o.after : "latest");
        let list: FetchableMessage[];
        if (o.after) list = all.filter(m => BigInt(m.id) > BigInt(o.after!)).slice(0, o.limit);
        else {
          const older = o.before ? all.filter(m => BigInt(m.id) < BigInt(o.before!)) : all;
          list = older.slice(-o.limit);
        }
        const map = new Map(list.reverse().map(m => [m.id, m] as const));
        return map;
      }
    }
  };
}

test("backfill pages through the whole history, skips bots, and resumes without refetching", async () => {
  const { dir, corpus } = tempCorpus();
  try {
    const channel = fakeChannel(250);
    const first = await backfillChannel(channel, corpus, { botName: "Asa" });
    assert.equal(first.complete, true);
    assert.equal(first.read, 250);
    assert.equal(corpus.size, 225, "every 10th message is a bot");
    assert.deepEqual(corpus.progress("c1"), { oldestId: "1001", newestId: "1250", complete: true });

    channel.calls.length = 0;
    const second = await backfillChannel(channel, corpus, { botName: "Asa" });
    assert.equal(second.read, 0);
    assert.deepEqual(channel.calls, ["after:1250"], "only checks for newer messages");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("backfill stops at maxMessages and continues from where it left off", async () => {
  const { dir, corpus } = tempCorpus();
  try {
    const channel = fakeChannel(250);
    const first = await backfillChannel(channel, corpus, { botName: "Asa", maxMessages: 100 });
    assert.equal(first.complete, false);
    assert.equal(first.read, 100);
    const second = await backfillChannel(channel, corpus, { botName: "Asa" });
    assert.equal(second.complete, true);
    assert.equal(second.read, 150);
    assert.equal(corpus.size, 225);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lines from the last hour aren't used as examples", () => {
  const { dir, corpus } = tempCorpus();
  try {
    corpus.add(entry("old", "ranked was rough last week ngl", "u1", NOW - DAY));
    corpus.add(entry("fresh", "oh it was generating a ranked image", "u2", NOW - 5 * 60_000));
    assert.deepEqual(corpus.search("ranked", 5, { now: NOW }), ["ranked was rough last week ngl"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reply lines copied from the examples are cut", () => {
  const examples = ["oh it was generating an image 😭", "it made this 😭"];
  assert.equal(
    stripCopiedLines("mango? very specific flavour of dread\nOh it was generating an image!! 😭", examples),
    "mango? very specific flavour of dread"
  );
  assert.equal(stripCopiedLines("frank is fine\nit made this 😭 lol", examples), "frank is fine");
  assert.equal(stripCopiedLines("this made me think of generating images", examples), "this made me think of generating images");
  assert.equal(stripCopiedLines("it made this 😭", examples), "it made this 😭", "keeps the reply if every line would go");
});

test("reactions are stored, counted and persisted", () => {
  const { dir, file, corpus } = tempCorpus();
  try {
    corpus.add({ ...entry("1", "bro got chopped by the barber again"), reactions: { "😭": 2 } });
    corpus.bumpReaction("1", "😭", 1);
    corpus.bumpReaction("1", "💀", 1);
    corpus.bumpReaction("1", "💀", -1);
    assert.deepEqual(corpus.reactionsOf("1"), { "😭": 3 });
    assert.equal(corpus.setReactions("1", { "🔥": 1 }), true);
    assert.equal(corpus.bumpReaction("missing", "😭", 1), false);
    corpus.flush();
    assert.deepEqual(new Corpus(file, { maxAgeDays: 0, saveDelayMs: 0 }).reactionsOf("1"), { "🔥": 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reaction is suggested only when several similar messages got it", () => {
  const { dir, corpus } = tempCorpus();
  try {
    corpus.add({ ...entry("1", "my hb got chopped at the barber lmao", "u1"), reactions: { "😭": 2 } });
    corpus.add({ ...entry("2", "the barber chopped my hair so bad", "u2"), reactions: { "😭": 1 } });
    corpus.add({ ...entry("3", "barber said trust me and then chopped it", "u3"), reactions: { "💀": 1 } });
    corpus.add(entry("4", "who is on for valorant ranked tonight", "u1"));
    corpus.add(entry("5", "valorant ranked queue is so slow", "u2"));
    assert.equal(corpus.suggestReaction("bro my barber chopped me again", { now: NOW }), "😭");
    assert.equal(corpus.suggestReaction("ranked valorant later?", { now: NOW }), null, "similar lines got no reactions");
    assert.equal(corpus.suggestReaction("zzz qqq", { now: NOW }), null, "nothing similar");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("backfill saves reactions, and fills them in for messages it already had", async () => {
  const { dir, corpus } = tempCorpus();
  try {
    const msg = (id: string, text: string, emoji?: string): FetchableMessage => ({
      id, author: { id: "u" + id, bot: false }, system: false, content: text, createdTimestamp: NOW - DAY,
      reactions: { cache: new Map(emoji ? [[emoji, { emoji: { id: null, name: emoji }, count: 2 }]] : []) }
    });
    corpus.add(entry("1001", "already saved line about the barber"));
    const channel: FetchableChannel = {
      id: "c1",
      messages: { async fetch() { return new Map([["1002", msg("1002", "new line about the barber chop", "😭")], ["1001", msg("1001", "already saved line about the barber", "💀")]]); } }
    };
    await backfillChannel(channel, corpus, { botName: "Asa", maxMessages: 2 });
    assert.deepEqual(corpus.reactionsOf("1002"), { "😭": 2 });
    assert.deepEqual(corpus.reactionsOf("1001"), { "💀": 2 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reply that only repeats earlier lines is detected", () => {
  const earlier = ["you look like you tried to describe dr. house but failed", "classic chopped"];
  assert.equal(allLinesCopied("classic chopped", earlier), true);
  assert.equal(allLinesCopied("you look like you tried to describe dr. house but failed\n\nclassic chopped", earlier), true);
  assert.equal(allLinesCopied("classic chopped\nbut fr he looks tired", earlier), false);
  assert.equal(allLinesCopied("anything", []), false);
});

test("words Asa keeps reusing across her recent replies are found", () => {
  const replies = [
    "you look like you tried to describe dr. house but failed\n\nclassic chopped",
    "still chopped but at least i can hop onn",
    "china says no but the world says yes and i'm still chopped so i'm not sure what to say"
  ];
  assert.deepEqual(overusedWords(replies), ["chopped"]);
  assert.deepEqual(overusedWords(["nice one bro", "valorant tonight?"]), []);
});

test("a reply reusing an overused word is caught, unless they said it themselves", () => {
  assert.deepEqual(reusedWords("ur still chopped lol", ["chopped"], "are you better now"), ["chopped"]);
  assert.deepEqual(reusedWords("nah he's not chopped", ["chopped"], "is he chopped?"), []);
  assert.deepEqual(reusedWords("taiwan runs itself", ["chopped"], "is taiwan a country"), []);
});

test("a reply that is just someone's earlier message, emoji and all, counts as copied", () => {
  const context = ["tel aviv 2026: yo mb pimp 🥀", "yo mb pimp 🥀"];
  assert.equal(allLinesCopied("yo mb pimp 🥀", context), true);
  assert.equal(allLinesCopied("Yo mb pimp", context), true);
  assert.equal(allLinesCopied("nah im not saying that", context), false);
});

test("a copied opening is cut when the line goes on with something new", () => {
  const context = ["yo mb pimp 🥀", "bro why are you asking that"];
  assert.equal(
    stripCopiedLines("yo mb pimp 🥀 what's up with the sudden interest in that", context),
    "what's up with the sudden interest in that"
  );
  assert.equal(stripCopiedLines("Yo, mb pimp! nah i'm good on that one", context), "nah i'm good on that one");
  assert.equal(stripCopiedLines("yo what's good", context), "yo what's good", "a shared first word isn't a copy");
});

test("Silver examples follow the current meaning even when filling from random chat", () => {
  const { dir, corpus } = tempCorpus();
  try {
    corpus.add(entry("1", "im stuck in silver again"));
    corpus.add(entry("2", "i like playing Silver"));
    corpus.add(entry("3", "Mina and Silver cosplayers"));
    corpus.add(entry("4", "i wanted to see silver surfer"));
    const rank = corpus.search("@player is silver in deadlock", 8, { now: NOW });
    assert.deepEqual(rank, ["im stuck in silver again"]);
    const hero = corpus.search("do you main Silver", 8, { now: NOW });
    assert.deepEqual(hero.sort(), ["Mina and Silver cosplayers", "i like playing Silver"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("style learns from short replies too and refits when the archive changes", () => {
  const { dir, corpus } = tempCorpus();
  try {
    corpus.add(entry("1", "im down"));
    const first = corpus.styleModel();
    assert.equal(first.count, 1);
    assert.equal(first.prompt(), "");
    assert.equal(corpus.styleModel(),first);
    corpus.add(entry("2", "you on tonight", "u2"));
    assert.equal(corpus.styleModel().count,2);
    corpus.update("2","i can be there");
    const second=corpus.styleModel();
    assert.ok(second.score("i can be there") > second.score("you on tonight"));
    corpus.optOut("u2");
    assert.equal(corpus.styleModel().count,1);
    corpus.remove("1");
    assert.equal(corpus.styleModel().count,0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
