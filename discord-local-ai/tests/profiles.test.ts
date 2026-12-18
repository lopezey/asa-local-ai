import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ProfileStore, sanitizeNotes, sensitiveNote, parseProfileAnswer, profilesPromptSection, pickCallback, dueForRefresh, type Note
} from "../src/profiles.ts";

const DAY = 86_400_000;
const store = () => new ProfileStore(join(mkdtempSync(join(tmpdir(), "asa-prof-")), "profiles.json"));

test("sensitive topics never become notes", () => {
  for (const s of ["has adhd", "goes to lincoln high school", "lives in denver", "is gay", "going to church sunday", "his mom is sick", "smokes weed"]) {
    assert.ok(sensitiveNote(s), s);
  }
  for (const s of ["mains silver in deadlock", "always cooking in ranked", "loves getting roasted", "queues with tlaloc"]) {
    assert.ok(!sensitiveNote(s), s);
  }
  const notes = sanitizeNotes(
    [
      { text: "mains silver in deadlock", kind: "interest" },
      { text: "has anxiety", kind: "ongoing" },
      { text: "Mains Silver in Deadlock!", kind: "interest" },
      { text: "grinding ranked this week", kind: "ongoing" },
      { text: "x", kind: "role" },
      "the group's 3am menace"
    ],
    1000
  );
  assert.deepEqual(notes.map(n => [n.text, n.kind]), [
    ["mains silver in deadlock", "interest"],
    ["grinding ranked this week", "ongoing"],
    ["the group's 3am menace", "interest"]
  ]);
  assert.equal(sanitizeNotes(Array.from({ length: 30 }, (_, i) => `likes game number ${i}`), 0).length, 10);
});

test("model answers are read as JSON even with extra words around them", () => {
  assert.deepEqual(parseProfileAnswer('sure: {"notes":[{"text":"plays cribbage","kind":"interest"}]} hope that helps'), [{ text: "plays cribbage", kind: "interest" }]);
  assert.deepEqual(parseProfileAnswer("no json here"), []);
});

test("the prompt block lists people, forbids dumping them, and adds a callback only when given", () => {
  const p = { userId: "1", notes: [{ text: "grinding ranked", kind: "ongoing" as const, ts: 0 }], readUpTo: 0, updatedAt: 0 };
  const block = profilesPromptSection([{ name: "Tláloc", profile: p }, { name: "empty", profile: { ...p, notes: [] } }]);
  assert.match(block, /- Tláloc: grinding ranked/);
  assert.doesNotMatch(block, /empty:/);
  assert.match(block, /if someone asks you to list or tell everything about a person, just banter instead/);
  assert.doesNotMatch(block, /how this went/);
  assert.match(profilesPromptSection([{ name: "Tláloc", profile: p }], { callback: { name: "Tláloc", note: p.notes[0] } }), /ask Tláloc how this went: grinding ranked/);
  assert.equal(profilesPromptSection([]), "");
});

test("callbacks are rare, only for ongoing things a few days old, and not repeated within a week", () => {
  const now = 100 * DAY;
  const note = (over: Partial<Note>): Note => ({ text: "job hunting", kind: "ongoing", ts: now - 3 * DAY, ...over });
  const prof = (notes: Note[]) => ({ userId: "1", notes, readUpTo: 0, updatedAt: 0 });
  assert.equal(pickCallback(prof([note({})]), now, 0.5), null, "most of the time, no callback");
  assert.equal(pickCallback(prof([note({})]), now, 0.01)?.text, "job hunting");
  assert.equal(pickCallback(prof([note({ ts: now - DAY })]), now, 0.01), null, "too fresh");
  assert.equal(pickCallback(prof([note({ askedAt: now - 2 * DAY })]), now, 0.01), null, "asked recently");
  assert.equal(pickCallback(prof([note({ kind: "interest" })]), now, 0.01), null, "only ongoing things");
});

test("only people with enough new messages get refreshed, busiest first, two at a time", () => {
  const counts = new Map([
    ["new-quiet", { newMessages: 5, total: 5 }],
    ["new-chatty", { newMessages: 40, total: 40 }],
    ["known-few", { newMessages: 3, total: 200 }],
    ["known-many", { newMessages: 20, total: 300 }],
    ["known-more", { newMessages: 25, total: 90 }]
  ]);
  const known = new Set(["known-few", "known-many", "known-more"]);
  const due = dueForRefresh(counts, id => (known.has(id) ? { userId: id, notes: [], readUpTo: 0, updatedAt: 0 } : undefined));
  assert.deepEqual(due, ["new-chatty", "known-more"]);
});

test("people can delete notes, clear everything, and opt out", () => {
  const s = store();
  s.set("1", sanitizeNotes(["plays cribbage", "loves getting roasted"], Date.now()), 0);
  assert.equal(s.forgetNote("1", 1), "plays cribbage");
  assert.deepEqual(s.get("1")!.notes.map(n => n.text), ["loves getting roasted"]);
  assert.equal(s.forgetNote("1", 9), null);
  s.clear("1");
  assert.equal(s.get("1"), undefined);
  s.set("2", sanitizeNotes(["plays cribbage"], Date.now()), 0);
  s.optOut("2");
  assert.equal(s.get("2"), undefined);
  s.set("2", sanitizeNotes(["plays cribbage"], Date.now()), 0);
  assert.equal(s.get("2"), undefined, "opted-out people get no new notes");
  s.optIn("2");
  assert.equal(s.isOptedOut("2"), false);
});

test("old notes fade after about four months", () => {
  const s = store();
  const now = 1000 * DAY;
  s.set("1", [{ text: "old thing", kind: "interest", ts: now - 200 * DAY }, { text: "new thing", kind: "interest", ts: now - DAY }], 0, now);
  assert.deepEqual(s.get("1", now)!.notes.map(n => n.text), ["new thing"]);
});
