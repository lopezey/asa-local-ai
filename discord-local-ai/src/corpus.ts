/**
 * Local archive of how people in the server actually talk, used as per-reply
 * style examples. Messages never leave this PC: they live in data/corpus.json,
 * and each reply pulls the few lines most related to what's being discussed
 * (BM25 keyword ranking over an in-memory inverted index, a few ms per query).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeStyleSample } from "./memory.ts";
import { GroupStyle } from "./style.ts";
import { silverMeaning } from "./policy.ts";

export interface CorpusEntry {
  id: string;
  channelId: string;
  authorId: string;
  ts: number;
  text: string;
  /** Emoji key (unicode emoji, or a custom emoji's id) -> how many people reacted with it. */
  reactions?: Record<string, number>;
}

export interface ScanProgress {
  oldestId?: string;
  newestId?: string;
  complete: boolean;
}

export interface FetchableMessage {
  id: string;
  author: { id: string; bot: boolean };
  system: boolean;
  content: string;
  createdTimestamp: number;
  reactions?: { cache: { values(): Iterable<{ emoji: { id: string | null; name: string | null }; count: number | null; me?: boolean }> } };
}

export interface FetchableChannel {
  id: string;
  messages: {
    fetch(options: { limit: number; before?: string; after?: string }): Promise<{ values(): Iterable<FetchableMessage> }>;
  };
}

interface Doc extends CorpusEntry {
  tokens: string[];
  norm: string;
}

interface CorpusFile {
  version: 1;
  optedOut: string[];
  progress: Record<string, ScanProgress>;
  entries: [string, string, string, number, string, Record<string, number>?][];
}

const DEFAULT_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data", "corpus.json");
const MAX_PER_AUTHOR = 3;
const BM25_K1 = 1.2;
const BM25_B = 0.75;

// Function words only: topic words like "game" or "play" must stay searchable.
const STOP = new Set(
  ("a an and are as at be been but by can could did do does dont for from had has have he her him his how i im " +
    "if in is it its just me my of on or our she so that thats the their them then there they this to too " +
    "u ur us was we were what when where which who why will with would you your youre")
    .split(" ")
);

export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(/[^a-z0-9']+/)) {
    const t = raw.replace(/'/g, "");
    if (t.length < 2 || t.length > 24 || STOP.has(t)) continue;
    out.push(t);
  }
  return out;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function maxAgeFromEnv(): number {
  const raw = process.env.CORPUS_MAX_AGE_DAYS;
  if (raw === undefined || raw.trim() === "") return 365;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 365;
}

export class Corpus {
  private docs: (Doc | undefined)[] = [];
  private byId = new Map<string, number>();
  private postings = new Map<string, number[]>();
  private live = 0;
  private learned?: { model: GroupStyle; expires: number };
  private totalTokens = 0;
  private optedOut = new Set<string>();
  private scan = new Map<string, ScanProgress>();
  private saveTimer: NodeJS.Timeout | undefined;
  private dirty = false;
  private readonly maxAgeDays: number;
  private readonly saveDelayMs: number;
  private readonly file: string;

  constructor(file = DEFAULT_FILE, opts: { maxAgeDays?: number; saveDelayMs?: number } = {}) {
    this.file = file;
    this.maxAgeDays = opts.maxAgeDays ?? maxAgeFromEnv();
    this.saveDelayMs = opts.saveDelayMs ?? 4000;
    this.load();
  }

  get size(): number {
    return this.live;
  }

  isOptedOut(authorId: string): boolean {
    return this.optedOut.has(authorId);
  }

  /** Adds one message. Returns false for junk, duplicates and opted-out authors. */
  add(entry: CorpusEntry, botName = "Asa", persist = true): boolean {
    if (this.byId.has(entry.id) || this.optedOut.has(entry.authorId)) return false;
    const text = sanitizeStyleSample(entry.text, botName);
    if (!text) return false;
    const words = text.split(/\s+/).length;
    if (words > 40 || !/[\p{L}\p{N}]/u.test(text)) return false;
    this.insert({ ...entry, text });
    if (persist) this.scheduleSave();
    return true;
  }

  remove(id: string, persist = true): boolean {
    const idx = this.byId.get(id);
    if (idx === undefined) return false;
    const doc = this.docs[idx]!;
    this.docs[idx] = undefined;
    this.byId.delete(id);
    this.learned = undefined;
    this.live--;
    this.totalTokens -= doc.tokens.length;
    if (persist) this.scheduleSave();
    return true;
  }

  /** Re-indexes an edited message. Returns true if the new text was kept. */
  update(id: string, text: string, botName = "Asa"): boolean {
    const idx = this.byId.get(id);
    if (idx === undefined) return false;
    const old = this.docs[idx]!;
    this.remove(id, false);
    const kept = this.add({ id, channelId: old.channelId, authorId: old.authorId, ts: old.ts, text, reactions: old.reactions }, botName, false);
    this.scheduleSave();
    return kept;
  }

  /** Stops collecting a person's messages and deletes the ones already saved. */
  optOut(authorId: string): number {
    this.optedOut.add(authorId);
    let removed = 0;
    for (const doc of this.docs) {
      if (doc && doc.authorId === authorId && this.remove(doc.id, false)) removed++;
    }
    this.scheduleSave();
    return removed;
  }

  optIn(authorId: string): void {
    this.optedOut.delete(authorId);
    this.scheduleSave();
  }

  progress(channelId: string): ScanProgress | undefined {
    const p = this.scan.get(channelId);
    return p ? { ...p } : undefined;
  }

  setProgress(channelId: string, p: ScanProgress): void {
    this.scan.set(channelId, { ...p });
    this.scheduleSave();
  }

  /**
   * Lines most related to `query`, at most 3 per person. With fill (default),
   * tops up with random recent lines so there are always style examples.
   */
  search(query: string, k = 8, opts: { now?: number; fill?: boolean; minAgeMs?: number } = {}): string[] {
    const now = opts.now ?? Date.now();
    // The last hour is about the ongoing chat; as examples the model mistakes it for context and repeats it.
    const { scores, usable } = this.rank(query, now, opts.minAgeMs ?? 3_600_000);

    const meaning = silverMeaning(query);
    const picked: string[] = [];
    const seen = new Set<string>();
    const perAuthor = new Map<string, number>();
    const take = (doc: Doc, capAuthors: boolean) => {
      if (picked.length >= k || seen.has(doc.norm)) return;
      // Only use examples that share the intended meaning of Silver.
      if (meaning && silverMeaning(doc.text) !== meaning) return;
      const n = perAuthor.get(doc.authorId) || 0;
      if (capAuthors && n >= MAX_PER_AUTHOR) return;
      perAuthor.set(doc.authorId, n + 1);
      seen.add(doc.norm);
      picked.push(doc.text);
    };

    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1] || this.docs[b[0]]!.ts - this.docs[a[0]]!.ts);
    for (const [i] of ranked) take(this.docs[i]!, true);

    if (!meaning && opts.fill !== false && picked.length < k) {
      const recent: Doc[] = [];
      for (let i = this.docs.length - 1; i >= 0 && recent.length < 2000; i--) {
        const d = this.docs[i];
        if (usable(d)) recent.push(d);
      }
      for (let i = recent.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [recent[i], recent[j]] = [recent[j], recent[i]];
      }
      for (const d of recent) {
        if (picked.length >= k) break;
        take(d, true);
      }
    }
    return picked;
  }

  /** BM25 scores of usable lines for `query` (doc index -> score). */
  private rank(query: string, now: number, minAgeMs: number) {
    const minTs = this.maxAgeDays > 0 ? now - this.maxAgeDays * 86_400_000 : -Infinity;
    const maxTs = now - minAgeMs;
    const queryNorm = normalize(query);
    const usable = (d: Doc | undefined): d is Doc => !!d && d.ts >= minTs && d.ts <= maxTs && d.norm !== queryNorm;

    const scores = new Map<number, number>();
    if (this.live > 0) {
      const avgLen = Math.max(1, this.totalTokens / this.live);
      for (const term of new Set(tokenize(query))) {
        const list = this.postings.get(term);
        if (!list) continue;
        const live = list.filter(i => this.docs[i]);
        if (!live.length) continue;
        const idf = Math.log(1 + (this.live - live.length + 0.5) / (live.length + 0.5));
        for (const i of live) {
          const doc = this.docs[i]!;
          if (!usable(doc)) continue;
          let tf = 0;
          for (const t of doc.tokens) if (t === term) tf++;
          const score = (idf * tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + (BM25_B * doc.tokens.length) / avgLen));
          scores.set(i, (scores.get(i) || 0) + score);
        }
      }
    }
    return { scores, usable };
  }

  reactionsOf(id: string): Record<string, number> | undefined {
    const idx = this.byId.get(id);
    return idx === undefined ? undefined : this.docs[idx]!.reactions;
  }

  setReactions(id: string, reactions: Record<string, number>, persist = true): boolean {
    const idx = this.byId.get(id);
    if (idx === undefined) return false;
    const clean = Object.fromEntries(Object.entries(reactions).filter(([, n]) => n > 0));
    this.docs[idx]!.reactions = Object.keys(clean).length ? clean : undefined;
    if (persist) this.scheduleSave();
    return true;
  }

  /** Adds (delta 1) or removes (delta -1) one person's reaction on a saved message. */
  bumpReaction(id: string, emoji: string, delta: number): boolean {
    const doc = this.byId.has(id) ? this.docs[this.byId.get(id)!]! : undefined;
    if (!doc) return false;
    return this.setReactions(id, { ...doc.reactions, [emoji]: (doc.reactions?.[emoji] || 0) + delta });
  }

  /**
   * The emoji people usually react with on messages like `text`, or null. Needs at least
   * `minSupport` similar messages with that emoji, and a fair share of the similar ones reacted to,
   * so Asa only reacts where the group clearly would.
   */
  suggestReaction(text: string, opts: { now?: number; minSupport?: number } = {}): string | null {
    const { scores } = this.rank(text, opts.now ?? Date.now(), 0);
    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
    if (!ranked.length) return null;
    const matches = ranked.filter(([, score]) => score >= ranked[0][1] * 0.35);
    const weight = new Map<string, number>(), support = new Map<string, number>();
    let reacted = 0;
    for (const [i, score] of matches) {
      const r = this.docs[i]!.reactions;
      if (!r) continue;
      reacted++;
      for (const emoji of Object.keys(r)) {
        weight.set(emoji, (weight.get(emoji) || 0) + score);
        support.set(emoji, (support.get(emoji) || 0) + 1);
      }
    }
    if (reacted / matches.length < 0.25) return null;
    const best = [...weight.entries()].sort((a, b) => b[1] - a[1])[0];
    return best && (support.get(best[0]) || 0) >= (opts.minSupport ?? 2) ? best[0] : null;
  }

  /** System-prompt block of real lines related to `query`, or "" if there aren't enough yet. */
  promptSection(query: string, opts: { k?: number; now?: number } = {}): string {
    return this.examplesFor(query, opts).section;
  }

  /** Refit lazily after imports, new messages, edits, deletions, opt-outs or expiry. */
  styleModel(now = Date.now()) {
    if (this.learned && now < this.learned.expires) return this.learned.model;
    const docs = this.trainingMessages(now);
    const expires = this.maxAgeDays > 0 && docs.length ? docs[0].ts + this.maxAgeDays * 86_400_000 + 1 : Infinity;
    const model = new GroupStyle(docs.map(d => d.text));
    this.learned = {model, expires};
    return model;
  }

  /** Every saved message, of any age (opted-out people excluded), oldest first. For recaps and games, not style. */
  allMessages(): CorpusEntry[] {
    return this.docs.filter((d): d is Doc => !!d && !this.optedOut.has(d.authorId)).sort((a, b) => a.ts - b.ts);
  }

  trainingMessages(now = Date.now()): CorpusEntry[] {
    const min = this.maxAgeDays > 0 ? now - this.maxAgeDays * 86_400_000 : -Infinity;
    return this.docs.filter((d): d is Doc => !!d && d.ts >= min && !this.optedOut.has(d.authorId))
      .sort((a,b) => a.ts-b.ts);
  }

  /** The example lines for `query` and the prompt block built from them ("" if too few). */
  examplesFor(query: string, opts: { k?: number; now?: number } = {}): { section: string; lines: string[] } {
    const lines = this.search(query, opts.k ?? 8, { now: opts.now });
    if (lines.length < 3) return { section: "", lines: [] };
    const section =
      "\nReal messages from people in this server about similar stuff. Use them ONLY as a style reference: " +
      "copy their tone, slang, message length, capitalization and punctuation. Never quote or repeat these lines, " +
      "and never bring up what they say (they're old messages, not part of this conversation):\n" +
      lines.map(l => `  "${l}"`).join("\n");
    return { section, lines };
  }

  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.dirty) return;
    this.dirty = false;
    const data: CorpusFile = {
      version: 1,
      optedOut: [...this.optedOut],
      progress: Object.fromEntries(this.scan),
      entries: this.docs
        .filter((d): d is Doc => !!d)
        .map(d => (d.reactions ? [d.id, d.channelId, d.authorId, d.ts, d.text, d.reactions] : [d.id, d.channelId, d.authorId, d.ts, d.text]))
    };
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify(data), "utf8");
    renameSync(tmp, this.file);
  }

  private scheduleSave(): void {
    this.dirty = true;
    if (this.saveDelayMs <= 0) return this.flush();
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), this.saveDelayMs);
    this.saveTimer.unref();
  }

  private insert(entry: CorpusEntry): void {
    const tokens = tokenize(entry.text);
    const idx = this.docs.length;
    this.docs.push({ ...entry, tokens, norm: normalize(entry.text) });
    this.byId.set(entry.id, idx);
    this.learned = undefined;
    this.live++;
    this.totalTokens += tokens.length;
    for (const t of new Set(tokens)) {
      const list = this.postings.get(t);
      if (list) list.push(idx);
      else this.postings.set(t, [idx]);
    }
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as Partial<CorpusFile>;
      for (const id of data.optedOut || []) this.optedOut.add(id);
      for (const [ch, p] of Object.entries(data.progress || {})) this.scan.set(ch, p);
      const entries = [...(data.entries || [])].sort((a, b) => a[3] - b[3]);
      for (const [id, channelId, authorId, ts, text, reactions] of entries) {
        if (!this.byId.has(id) && !this.optedOut.has(authorId)) this.insert({ id, channelId, authorId, ts, text, reactions });
      }
    } catch (err) {
      console.error("Could not read " + this.file + ":", (err as Error).message);
    }
  }
}

function copiedLineCheck(examples: string[]): (line: string) => boolean {
  const ex = examples.map(normalize).filter(e => e.split(" ").length >= 2);
  return line => {
    const n = normalize(line);
    return !!n && ex.some(e => n === e || ((" " + n + " ").includes(" " + e + " ") && n.length <= e.length + 12));
  };
}

/**
 * Cuts reply lines that just repeat one of the given lines: style examples small models
 * paste at the end, or Asa's own earlier replies. Keeps the reply as is if nothing would be left.
 */
export function stripCopiedLines(reply: string, examples: string[]): string {
  const copied = copiedLineCheck(examples);
  // A line that opens with one of them and then goes on ("yo mb pimp 🥀 what's up...") loses the opening.
  const openings = examples
    .map(e => normalize(e).split(" ").filter(Boolean))
    .filter(words => words.length >= 3)
    .map(words => new RegExp("^[^\\p{L}\\p{N}]*" + words.join("[^\\p{L}\\p{N}]+") + "(?![\\p{L}\\p{N}])[^\\p{L}\\p{N}]*", "iu"));
  const kept: string[] = [];
  for (const line of reply.split("\n")) {
    if (!line.trim()) {
      kept.push(line);
      continue;
    }
    if (copied(line)) continue;
    const cut = openings.reduce((l, re) => l.replace(re, ""), line);
    if (cut.trim()) kept.push(cut);
  }
  const out = kept.join("\n").trim();
  return out || reply;
}

/** True when every non-empty line of the reply repeats one of the given lines. */
export function allLinesCopied(reply: string, examples: string[]): boolean {
  const copied = copiedLineCheck(examples);
  const lines = reply.split("\n").filter(l => normalize(l));
  return lines.length > 0 && lines.every(copied);
}

// Everyday words that are fine to repeat; only distinctive words count as overused.
const COMMON = new Set(
  ("still not no yes yeah yea nah lol lmao bro like just get got gonna really know think one now even also some much more " +
    "out up all cant dont ok okay sure say said go going make made want see good bad thing things fr ngl tho though lil gotta")
    .split(" ")
);

/** Distinctive words that show up in at least `minReplies` of Asa's recent replies, most frequent first. */
export function overusedWords(replies: string[], minReplies = 2): string[] {
  const counts = new Map<string, number>();
  for (const reply of replies) {
    for (const w of new Set(tokenize(reply))) if (!COMMON.has(w) && w.length >= 3) counts.set(w, (counts.get(w) || 0) + 1);
  }
  return [...counts.entries()].filter(([, n]) => n >= minReplies).sort((a, b) => b[1] - a[1]).map(([w]) => w);
}

/** Overused words the reply uses again, ignoring any the person said in their own message. */
export function reusedWords(reply: string, overused: string[], userText: string): string[] {
  const theirs = new Set(tokenize(userText));
  const mine = new Set(tokenize(reply));
  return overused.filter(w => mine.has(w) && !theirs.has(w));
}

/** Custom emoji by id (what message.react() takes), unicode emoji as themselves. */
export function emojiKey(emoji: { id: string | null; name: string | null }): string | null {
  return emoji.id || emoji.name || null;
}

function reactionsOfMessage(m: FetchableMessage): Record<string, number> | undefined {
  const out: Record<string, number> = {};
  for (const r of m.reactions?.cache.values() || []) {
    const key = emojiKey(r.emoji);
    const n = (r.count || 0) - (r.me ? 1 : 0); // her own reactions aren't the group's
    if (key && n > 0) out[key] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

function byIdAsc(a: FetchableMessage, b: FetchableMessage): number {
  const x = BigInt(a.id), y = BigInt(b.id);
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Reads a channel's history into the corpus, 100 messages per request.
 * Resumable: first catches up on messages newer than the last scan, then keeps
 * going backwards from the oldest message reached so far.
 */
export async function backfillChannel(
  channel: FetchableChannel,
  corpus: Corpus,
  opts: { botName?: string; botId?: string; maxMessages?: number; signal?: AbortSignal; onProgress?: (read: number) => void } = {}
): Promise<{ read: number; added: number; complete: boolean }> {
  const max = opts.maxMessages ?? Infinity;
  const p: ScanProgress = corpus.progress(channel.id) ?? { complete: false };
  let read = 0, added = 0;

  const ingest = (msgs: FetchableMessage[]) => {
    for (const m of msgs) {
      if (m.author.bot || m.system || !m.content || m.author.id === opts.botId) continue;
      const reactions = reactionsOfMessage(m);
      if (corpus.add({ id: m.id, channelId: channel.id, authorId: m.author.id, ts: m.createdTimestamp, text: m.content, reactions }, opts.botName, false)) {
        added++;
      } else if (reactions) {
        // Already saved (e.g. by an earlier scan): fill in its reactions.
        corpus.setReactions(m.id, reactions, false);
      }
    }
    read += msgs.length;
    corpus.setProgress(channel.id, p);
    opts.onProgress?.(read);
  };

  if (p.newestId) {
    while (read < max) {
      opts.signal?.throwIfAborted();
      const msgs = [...(await channel.messages.fetch({ limit: 100, after: p.newestId })).values()].sort(byIdAsc);
      if (!msgs.length) break;
      p.newestId = msgs[msgs.length - 1].id;
      ingest(msgs);
      if (msgs.length < 100) break;
    }
  }

  while (!p.complete && read < max) {
    opts.signal?.throwIfAborted();
    const limit = Math.min(100, max - read);
    const batch = await channel.messages.fetch(p.oldestId ? { limit, before: p.oldestId } : { limit });
    const msgs = [...batch.values()].sort(byIdAsc);
    if (!msgs.length) {
      p.complete = true;
      corpus.setProgress(channel.id, p);
      break;
    }
    p.oldestId = msgs[0].id;
    const last = msgs[msgs.length - 1].id;
    if (!p.newestId || BigInt(last) > BigInt(p.newestId)) p.newestId = last;
    if (msgs.length < limit) p.complete = true;
    ingest(msgs);
  }

  corpus.flush();
  return { read, added, complete: p.complete };
}

export const corpus = new Corpus();
process.on("exit", () => corpus.flush());
