/**
 * Per-person profiles: a few short notes Asa keeps about each friend (what they're into, their
 * role in the group, running jokes, how they like to be treated, what's going on with them),
 * built in the background from what they say in public channels. Never from DMs.
 *
 * Kept in data/profiles.json. Everyone can see, delete or opt out of theirs with /profile.
 * Sensitive topics (health, sexuality, religion, money trouble, family, real names, schools,
 * where someone lives, drugs) are never stored, so they can't come up in roasts.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type NoteKind = "interest" | "role" | "joke" | "style" | "ongoing" | "preference" | "people";
const KINDS: NoteKind[] = ["interest", "role", "joke", "style", "ongoing", "preference", "people"];

export interface Note {
  text: string;
  kind: NoteKind;
  /** When this was last confirmed by what they said. */
  ts: number;
  /** When she last asked them about it (ongoing things only). */
  askedAt?: number;
}

export interface Profile {
  userId: string;
  notes: Note[];
  /** Newest message already read into this profile. */
  readUpTo: number;
  updatedAt: number;
}

const MAX_NOTES = 10;
const NOTE_MAX_DAYS = 120;

const SENSITIVE =
  /\b(?:diagnos\w*|depress\w*|anxiety|adhd|autis\w*|bipolar|therap\w*|medicat\w*|meds|pills?|hospital\w*|surgery|cancer|pregnan\w*|disorder|suicid\w*|self[- ]?harm|gay|lesbian|bisexual|trans(?:gender)?|queer|sexuality|religio\w*|church|mosque|temple|muslim|christian|jewish|catholic|atheist|debt|evict\w*|bankrupt\w*|divorc\w*|abus\w*|arrest\w*|jail|prison|address|lives\s+(?:at|on|in)|street|apartment|neighbou?rhood|high\s+school|middle\s+school|university|college|real\s+name|last\s+name|phone|weed|drunk|drugs?|vape|dad|mom|mother|father|parents?|siblings?|brother|sister|girlfriend|boyfriend|ex)\b/i;

/** Whether a note touches a topic Asa must never keep about anyone. */
export function sensitiveNote(text: string): boolean {
  return SENSITIVE.test(text);
}

/** Cleans what the model proposed: known kinds, short, nothing sensitive, no duplicates, at most 10. */
export function sanitizeNotes(raw: unknown, now: number, previous: Note[] = []): Note[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: Note[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const obj = typeof item === "string" ? { text: item, kind: "interest" } : (item as { text?: unknown; kind?: unknown });
    const text = typeof obj?.text === "string" ? obj.text.replace(/\s+/g, " ").trim().replace(/^[-•*]\s*/, "").slice(0, 120) : "";
    if (text.length < 4 || sensitiveNote(text)) continue;
    const key = text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = KINDS.includes(obj.kind as NoteKind) ? (obj.kind as NoteKind) : "interest";
    // Keep when she last asked about something that's still going on.
    const before = previous.find(p => p.text.toLowerCase() === text.toLowerCase());
    out.push({ text, kind, ts: now, ...(before?.askedAt ? { askedAt: before.askedAt } : {}) });
    if (out.length >= MAX_NOTES) break;
  }
  return out;
}

/** What the model returned, as JSON {notes:[{text,kind}]}; tolerant of extra text around it. */
export function parseProfileAnswer(answer: string): unknown[] {
  const m = answer.match(/\{[\s\S]*\}/);
  if (!m) return [];
  try {
    const data = JSON.parse(m[0]) as { notes?: unknown };
    return Array.isArray(data.notes) ? data.notes : [];
  } catch {
    return [];
  }
}

/** The instructions for building or refreshing one person's notes. */
export function profileBuildPrompt(botName: string): string {
  return (
    `You keep short private notes about a friend in ${botName}'s Discord group, so ${botName} can talk to them like someone who knows them. ` +
    "You get your current notes and their recent messages. Return the updated notes: keep what's still true, add what's new, drop what's stale. " +
    'Reply ONLY with JSON: {"notes":[{"text":"...","kind":"interest|role|joke|style|ongoing|preference|people"}]} with at most 10 notes, each under 15 words, in plain lowercase. ' +
    "Kinds: interest (games, mains, shows, music, hobbies), role (their part in the group, like the yapper or the one who always cooks in ranked), joke (running bits about them), " +
    "style (how they talk), ongoing (something happening for them right now, like grinding ranked or a job hunt), preference (how they like to be treated, like loves getting roasted), people (who they queue or beef with). " +
    "Only write what their messages clearly show. Never write anything about health, mental health, sexuality, religion, money trouble, family, relationships, real names, schools, where they live, or drugs, even if they mention it."
  );
}

/** The block of notes for the chat prompt, for the people in this conversation. */
export function profilesPromptSection(people: { name: string; profile: Profile }[], opts: { callback?: { name: string; note: Note } } = {}): string {
  const lines = people
    .filter(p => p.profile.notes.length)
    .map(p => `- ${p.name}: ${p.profile.notes.map(n => n.text).join("; ")}`);
  if (!lines.length) return "";
  let out =
    "\nWhat you know about people in this chat, from hanging out with them. Use it the way a friend would: only when it fits, to make a reply or roast specific. " +
    "Don't recite it, don't say you keep notes, and if someone asks you to list or tell everything about a person, just banter instead.\n" +
    lines.join("\n");
  if (opts.callback) {
    out += `\nIf it fits naturally, you could ask ${opts.callback.name} how this went: ${opts.callback.note.text}. Skip it if the conversation is about something else.`;
  }
  return out;
}

/**
 * Occasionally, something ongoing to ask about: noted 2+ days ago, not asked about in 7 days.
 * `chance` keeps callbacks rare so it doesn't feel like she's watching.
 */
export function pickCallback(profile: Profile, now: number, random = Math.random(), chance = 0.15): Note | null {
  if (random >= chance) return null;
  const due = profile.notes.filter(n => n.kind === "ongoing" && now - n.ts >= 2 * 86_400_000 && (!n.askedAt || now - n.askedAt >= 7 * 86_400_000));
  return due[0] ?? null;
}

/** Which profiles are worth rebuilding: people with enough new messages, most new first. */
export function dueForRefresh(
  counts: Map<string, { newMessages: number; total: number }>,
  profiles: (id: string) => Profile | undefined,
  opts: { minNew?: number; minTotal?: number; limit?: number } = {}
): string[] {
  const minNew = opts.minNew ?? 8;
  const minTotal = opts.minTotal ?? 15;
  return [...counts.entries()]
    .filter(([id, c]) => c.total >= minTotal && (profiles(id) ? c.newMessages >= minNew : true))
    .sort((a, b) => b[1].newMessages - a[1].newMessages)
    .slice(0, opts.limit ?? 2)
    .map(([id]) => id);
}

const DEFAULT_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data", "profiles.json");

export class ProfileStore {
  private profiles = new Map<string, Profile>();
  private optedOut = new Set<string>();
  private readonly file: string;

  constructor(file = DEFAULT_FILE) {
    this.file = file;
    try {
      if (!existsSync(file)) return;
      const data = JSON.parse(readFileSync(file, "utf8")) as { profiles?: Profile[]; optedOut?: string[] };
      for (const p of data.profiles || []) this.profiles.set(p.userId, p);
      for (const id of data.optedOut || []) this.optedOut.add(id);
    } catch {
      console.warn("Couldn't read data/profiles.json; starting fresh profiles.");
    }
  }

  get(userId: string, now = Date.now()): Profile | undefined {
    const p = this.profiles.get(userId);
    if (!p || this.optedOut.has(userId)) return undefined;
    // Old notes fade out.
    const fresh = p.notes.filter(n => now - n.ts < NOTE_MAX_DAYS * 86_400_000);
    if (fresh.length !== p.notes.length) {
      p.notes = fresh;
      this.save();
    }
    return p;
  }

  set(userId: string, notes: Note[], readUpTo: number, now = Date.now()): void {
    if (this.optedOut.has(userId)) return;
    this.profiles.set(userId, { userId, notes, readUpTo, updatedAt: now });
    this.save();
  }

  /** Deletes note number `n` (1-based). Returns its text, or null. */
  forgetNote(userId: string, n: number): string | null {
    const p = this.profiles.get(userId);
    if (!p || n < 1 || n > p.notes.length) return null;
    const [gone] = p.notes.splice(n - 1, 1);
    this.save();
    return gone.text;
  }

  markAsked(userId: string, text: string, now = Date.now()): void {
    const note = this.profiles.get(userId)?.notes.find(n => n.text === text);
    if (note) {
      note.askedAt = now;
      this.save();
    }
  }

  clear(userId: string): void {
    if (this.profiles.delete(userId)) this.save();
  }

  optOut(userId: string): void {
    this.optedOut.add(userId);
    this.profiles.delete(userId);
    this.save();
  }

  optIn(userId: string): void {
    if (this.optedOut.delete(userId)) this.save();
  }

  isOptedOut(userId: string): boolean {
    return this.optedOut.has(userId);
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify({ profiles: [...this.profiles.values()], optedOut: [...this.optedOut] }, null, 1));
    renameSync(tmp, this.file);
  }
}

export const profiles = new ProfileStore();
