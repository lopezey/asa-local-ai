/**
 * Every message people reacted to, including picture-only posts, links and long messages that the
 * style corpus leaves out. Used only for recaps (Asa Wrapped), never for how she talks.
 * Stored in data/reactions.json; bot messages and opted-out people are never kept.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ReactedMessage {
  id: string;
  channelId: string;
  authorId: string;
  ts: number;
  /** The message text, cut to 180 characters ("" for a picture-only post). */
  text: string;
  /** It has a picture or other attachment (links to Discord files expire, so only this is kept). */
  media: boolean;
  /** Emoji key (unicode emoji, or a custom emoji's id) -> how many people reacted with it. */
  reactions: Record<string, number>;
}

/** What the log needs from a Discord message. */
export interface ReactableMessage {
  id: string;
  channelId: string;
  author: { id: string; bot: boolean };
  system?: boolean;
  content: string;
  createdTimestamp: number;
  attachments?: { size: number };
  embeds?: { length: number };
  reactions?: { cache: { values(): Iterable<{ emoji: { id: string | null; name: string | null }; count: number | null; me?: boolean }> } };
}

interface LogFile {
  version: 1;
  /** Channels whose whole history has been read for reactions. */
  scanned: string[];
  /** Per channel, the oldest message reached so far by an unfinished scan. */
  cursor: Record<string, string>;
  messages: ReactedMessage[];
}

const DEFAULT_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data", "reactions.json");

export function reactionsOf(m: ReactableMessage): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of m.reactions?.cache.values() || []) {
    const key = r.emoji.id || r.emoji.name;
    // Her own reactions don't count: recaps are about what people reacted to.
    const n = (r.count || 0) - (r.me ? 1 : 0);
    if (key && n > 0) out[key] = n;
  }
  return out;
}

export class ReactionLog {
  private byId = new Map<string, ReactedMessage>();
  private scanned = new Set<string>();
  private cursor = new Map<string, string>();
  private saveTimer: NodeJS.Timeout | undefined;
  private readonly file: string;

  constructor(file = DEFAULT_FILE) {
    this.file = file;
    try {
      if (!existsSync(file)) return;
      const data = JSON.parse(readFileSync(file, "utf8")) as LogFile;
      for (const m of data.messages || []) this.byId.set(m.id, m);
      for (const id of data.scanned || []) this.scanned.add(id);
      for (const [ch, id] of Object.entries(data.cursor || {})) this.cursor.set(ch, id);
    } catch {
      console.warn("Couldn't read data/reactions.json; starting a new reaction log.");
    }
  }

  get size(): number {
    return this.byId.size;
  }

  /** Saves (or updates, or drops when its reactions are gone) one message from Discord. */
  record(m: ReactableMessage, skip?: (authorId: string) => boolean, persist = true): void {
    if (m.author.bot || m.system || skip?.(m.author.id)) return;
    const reactions = reactionsOf(m);
    if (!Object.keys(reactions).length) {
      if (this.byId.delete(m.id) && persist) this.scheduleSave();
      return;
    }
    this.byId.set(m.id, {
      id: m.id,
      channelId: m.channelId,
      authorId: m.author.id,
      ts: m.createdTimestamp,
      text: (m.content || "").replace(/\s+/g, " ").trim().slice(0, 180),
      media: (m.attachments?.size || 0) > 0 || (!m.content && (m.embeds?.length || 0) > 0),
      reactions
    });
    if (persist) this.scheduleSave();
  }

  remove(id: string): void {
    if (this.byId.delete(id)) this.scheduleSave();
  }

  /** Forget everything by someone who opted out. */
  forgetAuthor(authorId: string): void {
    let changed = false;
    for (const [id, m] of this.byId) if (m.authorId === authorId) changed = this.byId.delete(id) || changed;
    if (changed) this.scheduleSave();
  }

  all(): ReactedMessage[] {
    return [...this.byId.values()];
  }

  isScanned(channelId: string): boolean {
    return this.scanned.has(channelId);
  }

  scanCursor(channelId: string): string | undefined {
    return this.cursor.get(channelId);
  }

  setScanCursor(channelId: string, oldestId: string | undefined, done: boolean): void {
    if (done) {
      this.scanned.add(channelId);
      this.cursor.delete(channelId);
    } else if (oldestId) {
      this.cursor.set(channelId, oldestId);
    }
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 4000);
    this.saveTimer.unref?.();
  }

  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const data: LogFile = { version: 1, scanned: [...this.scanned], cursor: Object.fromEntries(this.cursor), messages: this.all() };
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, this.file);
  }
}

/**
 * Reads a channel's whole history once, newest to oldest, keeping only messages people reacted to.
 * Resumes where it stopped after a restart. Text-only history lives in the corpus; this pass exists
 * so pictures and other skipped posts count too.
 */
export async function scanChannelReactions(
  channel: { id: string; messages: { fetch(o: { limit: number; before?: string }): Promise<{ values(): Iterable<ReactableMessage> }> } },
  log: ReactionLog,
  opts: { skip?: (authorId: string) => boolean; signal?: AbortSignal; pauseMs?: number } = {}
): Promise<number> {
  if (log.isScanned(channel.id)) return 0;
  let before = log.scanCursor(channel.id);
  let read = 0;
  for (;;) {
    opts.signal?.throwIfAborted();
    const batch = [...(await channel.messages.fetch(before ? { limit: 100, before } : { limit: 100 })).values()];
    for (const m of batch) log.record(m, opts.skip, false);
    read += batch.length;
    if (batch.length) before = batch.reduce((a, b) => (BigInt(a.id) < BigInt(b.id) ? a : b)).id;
    const done = batch.length < 100;
    log.setScanCursor(channel.id, before, done);
    if (done) break;
    if (opts.pauseMs) await new Promise(r => setTimeout(r, opts.pauseMs));
  }
  log.flush();
  return read;
}

export const reactionLog = new ReactionLog();
process.on("exit", () => reactionLog.flush());
