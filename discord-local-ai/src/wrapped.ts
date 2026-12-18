/**
 * "Asa Wrapped": a monthly or yearly recap of the server built from the saved chat history
 * (data/corpus.json). Pure functions here; posting and scheduling live in index.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tokenize, type CorpusEntry } from "./corpus.ts";
import type { ReactedMessage } from "./reactlog.ts";

/** A message shown in the recap: text may be empty when it was a picture. */
export type RecapMessage = Pick<CorpusEntry, "id" | "channelId" | "authorId" | "ts" | "text"> & { media?: boolean };

export interface Period {
  label: string; // "November 2026" or "2026"
  key: string; // "2026-11" or "2026"
  from: number;
  to: number;
}

/** The calendar month `offset` months from the one containing `now` (local time). */
export function monthPeriod(now: Date, offset = 0): Period {
  const start = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  const label = start.toLocaleString("en-US", { month: "long", year: "numeric" });
  const key = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}`;
  return { label, key, from: start.getTime(), to: end.getTime() };
}

export function yearPeriod(year: number): Period {
  return { label: String(year), key: String(year), from: new Date(year, 0, 1).getTime(), to: new Date(year + 1, 0, 1).getTime() };
}

export interface Award {
  title: string;
  userId: string;
  detail: string;
}

export interface WrappedStats {
  period: Period;
  messages: number;
  people: number;
  topPeople: { userId: string; count: number }[];
  signatureWords: { userId: string; word: string; count: number }[];
  topReactions: { emoji: string; count: number }[];
  mostReacted?: { entry: RecapMessage; total: number };
  awards: Award[];
}

// Common chat filler that says nothing about a person. Slang like "lol" or "bro" stays: that's the fun part.
const FILLER = new Set(
  ("about all also any back been come could didnt doesnt dont even get go going gonna got good guys has have here " +
    "into know like lot make more much need not now one only out over really right said say see some still sure take " +
    "than thing think time want way well yeah yes yea just its thats some than then them these those very").split(" ")
);

const NIGHT_START = 0; // midnight
const NIGHT_END = 5; // up to 4:59am

/**
 * Stats for one period. `isPublic` keeps messages from private channels out of anything quoted.
 * Hours use the process time zone (set TZ in Docker).
 */
export function computeWrapped(
  entries: CorpusEntry[],
  period: Period,
  opts: { excludeIds?: string[]; isPublic?: (channelId: string) => boolean; reacted?: ReactedMessage[] } = {}
): WrappedStats {
  // With a reaction log, reactions come from it (pictures and long posts included) and the
  // corpus copies are ignored, so nothing counts twice.
  const exclude = new Set(opts.excludeIds || []);
  const inPeriod = entries.filter(e => e.ts >= period.from && e.ts < period.to && !exclude.has(e.authorId));
  const per = new Map<string, { count: number; chars: number; night: number; cried: number; reacts: number; words: Map<string, number>; totalWords: number }>();
  const allWords = new Map<string, number>();
  let allWordTotal = 0;
  const reactions = new Map<string, number>();
  let mostReacted: { entry: RecapMessage; total: number } | undefined;
  const useLog = !!opts.reacted;
  const tally = (e: RecapMessage & { reactions?: Record<string, number> }, cried: (n: number) => void) => {
    let total = 0;
    for (const [emoji, n] of Object.entries(e.reactions || {})) {
      reactions.set(emoji, (reactions.get(emoji) || 0) + n);
      total += n;
      if (emoji === "😭") cried(n);
    }
    if (total > 0 && (!opts.isPublic || opts.isPublic(e.channelId)) && (!mostReacted || total > mostReacted.total)) {
      mostReacted = { entry: e, total };
    }
    return total;
  };

  for (const e of inPeriod) {
    let p = per.get(e.authorId);
    if (!p) per.set(e.authorId, (p = { count: 0, chars: 0, night: 0, cried: 0, reacts: 0, words: new Map(), totalWords: 0 }));
    p.count++;
    p.chars += e.text.length;
    const hour = new Date(e.ts).getHours();
    if (hour >= NIGHT_START && hour < NIGHT_END) p.night++;
    for (const w of tokenize(e.text)) {
      if (FILLER.has(w) || /^\d+$/.test(w)) continue;
      p.words.set(w, (p.words.get(w) || 0) + 1);
      p.totalWords++;
      allWords.set(w, (allWords.get(w) || 0) + 1);
      allWordTotal++;
    }
    if (!useLog) p.reacts += tally(e, n => (p.cried += n));
  }
  if (useLog) {
    for (const r of opts.reacted!) {
      if (r.ts < period.from || r.ts >= period.to || exclude.has(r.authorId)) continue;
      let p = per.get(r.authorId);
      // Someone whose only posts were pictures still shows up for reaction awards.
      if (!p) per.set(r.authorId, (p = { count: 0, chars: 0, night: 0, cried: 0, reacts: 0, words: new Map(), totalWords: 0 }));
      const author = p;
      author.reacts += tally(r, n => (author.cried += n));
    }
  }

  const people = [...per.entries()].filter(([, p]) => p.count > 0 || p.reacts > 0);
  const talkers = people.filter(([, p]) => p.count > 0);
  const topPeople = talkers.map(([userId, p]) => ({ userId, count: p.count })).sort((a, b) => b.count - a.count);

  // A person's signature word: one they use far more than everyone else does.
  const signatureWords: WrappedStats["signatureWords"] = [];
  for (const [userId, p] of people) {
    if (p.totalWords < 30) continue;
    let best: { word: string; count: number; lift: number } | undefined;
    for (const [word, count] of p.words) {
      if (count < 4) continue;
      const lift = (count / p.totalWords) / ((allWords.get(word) || 1) / Math.max(1, allWordTotal));
      if (!best || lift > best.lift || (lift === best.lift && count > best.count)) best = { word, count, lift };
    }
    if (best) signatureWords.push({ userId, word: best.word, count: best.count });
  }
  signatureWords.sort((a, b) => b.count - a.count);

  const awards: Award[] = [];
  const pick = (score: (p: (typeof people)[number][1]) => number, min = 1) => {
    let best: [string, number] | undefined;
    for (const [id, p] of people) {
      const s = score(p);
      if (s >= min && (!best || s > best[1])) best = [id, s];
    }
    return best;
  };
  const yapper = pick(p => p.count);
  if (yapper) awards.push({ title: "certified yapper", userId: yapper[0], detail: `${yapper[1]} messages` });
  const owl = pick(p => p.night, 3);
  if (owl) awards.push({ title: "3am menace", userId: owl[0], detail: `${owl[1]} messages between midnight and 5am` });
  const cried = pick(p => p.cried, 2);
  if (cried) awards.push({ title: "most 😭'd at", userId: cried[0], detail: `${cried[1]} 😭 reactions` });
  const regulars = people.filter(([, p]) => p.count >= 20);
  if (regulars.length >= 2) {
    const avg = (p: { chars: number; count: number }) => p.chars / p.count;
    const essay = regulars.reduce((a, b) => (avg(b[1]) > avg(a[1]) ? b : a));
    const short = regulars.reduce((a, b) => (avg(b[1]) < avg(a[1]) ? b : a));
    awards.push({ title: "essay writer", userId: essay[0], detail: `${Math.round(avg(essay[1]))} characters a message on average` });
    if (short[0] !== essay[0]) awards.push({ title: "man of few words", userId: short[0], detail: `${Math.round(avg(short[1]))} characters a message on average` });
  }
  const lurkers = people.filter(([, p]) => p.count >= 5);
  if (lurkers.length >= 3) {
    const lurker = lurkers.reduce((a, b) => (b[1].count < a[1].count ? b : a));
    awards.push({ title: "professional lurker", userId: lurker[0], detail: `only ${lurker[1].count} messages` });
  }

  return {
    period,
    messages: inPeriod.length,
    people: talkers.length,
    topPeople,
    signatureWords,
    topReactions: [...reactions.entries()].map(([emoji, count]) => ({ emoji, count })).sort((a, b) => b.count - a.count).slice(0, 5),
    mostReacted,
    awards
  };
}

/** Custom emoji are stored by id; show them the way Discord renders them. */
export function emojiText(key: string): string {
  return /^\d+$/.test(key) ? `<:e:${key}>` : key;
}

/** The recap as one Discord message (under 2000 characters). `roasts` maps award title to a one-liner. */
export function formatWrapped(
  s: WrappedStats,
  nameOf: (userId: string) => string,
  opts: { guildId?: string; botName?: string; roasts?: Record<string, string> } = {}
): string {
  const bot = (opts.botName || "Asa").toLowerCase();
  if (s.messages < 20) return `not enough chat in ${s.period.label} for a ${bot} wrapped yet. yall gotta talk more`;
  const lines: string[] = [`## ${bot} wrapped: ${s.period.label}`, `${s.messages} messages from ${s.people} people`, ""];
  lines.push("**top yappers**");
  s.topPeople.slice(0, 5).forEach((p, i) => lines.push(`${i + 1}. ${nameOf(p.userId)} (${p.count})`));
  if (s.signatureWords.length) {
    lines.push("", "**signature words**");
    for (const w of s.signatureWords.slice(0, 6)) lines.push(`${nameOf(w.userId)}: "${w.word}" (${w.count}x)`);
  }
  if (s.topReactions.length) {
    lines.push("", "**top reactions**", s.topReactions.map(r => `${emojiText(r.emoji)} ${r.count}`).join("   "));
  }
  if (s.mostReacted) {
    const e = s.mostReacted.entry;
    const link = opts.guildId ? ` ([jump](https://discord.com/channels/${opts.guildId}/${e.channelId}/${e.id}))` : "";
    const quote = e.text ? `> ${e.text.slice(0, 180)}` : "> 📷 *a picture*";
    lines.push("", `**most reacted message** (${s.mostReacted.total} reactions)`, quote + (e.text && e.media ? " 📷" : ""), `— ${nameOf(e.authorId)}${link}`);
  }
  if (s.awards.length) {
    lines.push("", "**awards**");
    for (const a of s.awards) {
      const roast = opts.roasts?.[a.title];
      lines.push(`🏆 **${a.title}**: ${nameOf(a.userId)} (${a.detail})${roast ? ` — ${roast}` : ""}`);
    }
  }
  let out = lines.join("\n");
  while (out.length > 1990 && lines.length > 4) {
    lines.splice(lines.length - 1, 1);
    out = lines.join("\n");
  }
  return out;
}

// ---- Which periods were already posted ----

const STATE_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data", "wrapped.json");

interface WrappedState {
  posted: string[];
}

export function loadWrappedState(file = STATE_FILE): WrappedState {
  try {
    if (existsSync(file)) return { posted: [], ...(JSON.parse(readFileSync(file, "utf8")) as Partial<WrappedState>) };
  } catch {
    // Start fresh on a damaged file.
  }
  return { posted: [] };
}

export function saveWrappedState(state: WrappedState, file = STATE_FILE): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ posted: state.posted.slice(-60) }, null, 2));
}

/**
 * Which recaps are due at `now`: last month's from the 1st at noon, and last year's on January 1st.
 * Already-posted keys are skipped.
 */
export function dueRecaps(now: Date, posted: string[]): Period[] {
  if (now.getDate() !== 1 || now.getHours() < 12) return [];
  const due: Period[] = [];
  const month = monthPeriod(now, -1);
  if (!posted.includes(month.key)) due.push(month);
  if (now.getMonth() === 0) {
    const year = yearPeriod(now.getFullYear() - 1);
    if (!posted.includes(year.key)) due.push(year);
  }
  return due;
}
