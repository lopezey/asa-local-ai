/**
 * "Who said it?": Asa posts a real line from the saved chat history and people guess who wrote it.
 * Pure picking and scoring here; the Discord round (buttons, timer) lives in index.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CorpusEntry } from "./corpus.ts";

export interface Round {
  quote: CorpusEntry;
  choices: string[]; // user ids, shuffled, includes quote.authorId
}

type Rng = () => number;

function shuffle<T>(items: T[], rng: Rng): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** A line worth guessing: long enough to have a voice, short enough to read at a glance. */
export function guessable(text: string): boolean {
  const words = text.trim().split(/\s+/).length;
  return text.length >= 20 && text.length <= 180 && words >= 4 && !/@\w|<[@#]/.test(text);
}

/**
 * Picks a quote and up to 4 answer choices. Only lines from `isPublic` channels by people who are
 * still in the server (`isMember`), skipping ids in `recent`. null if there aren't enough people.
 */
export function pickRound(
  entries: CorpusEntry[],
  opts: { isMember: (id: string) => boolean; isPublic?: (channelId: string) => boolean; recent?: Set<string>; rng?: Rng; choices?: number }
): Round | null {
  const rng = opts.rng || Math.random;
  const counts = new Map<string, number>();
  for (const e of entries) if (opts.isMember(e.authorId)) counts.set(e.authorId, (counts.get(e.authorId) || 0) + 1);
  // Choices come from people who talk enough that guessing them is fair.
  const regulars = [...counts.entries()].filter(([, n]) => n >= 10).map(([id]) => id);
  if (regulars.length < 2) return null;
  const pool = entries.filter(
    e => regulars.includes(e.authorId) && guessable(e.text) && !opts.recent?.has(e.id) && (!opts.isPublic || opts.isPublic(e.channelId))
  );
  if (!pool.length) return null;
  const quote = pool[Math.floor(rng() * pool.length)];
  const others = shuffle(regulars.filter(id => id !== quote.authorId), rng).slice(0, (opts.choices ?? 4) - 1);
  return { quote, choices: shuffle([quote.authorId, ...others], rng) };
}

/** Points for a finished round: 1 for every right guess, +1 for the first right one. The author can't score. */
export function scoreRound(authorId: string, guesses: { userId: string; choice: string }[]): Map<string, number> {
  const points = new Map<string, number>();
  let first = true;
  for (const g of guesses) {
    if (g.userId === authorId || g.choice !== authorId) continue;
    points.set(g.userId, (points.get(g.userId) || 0) + (first ? 2 : 1));
    first = false;
  }
  return points;
}

// ---- Leaderboard ----

const SCORES_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data", "whosaid.json");

export interface Scoreboard {
  points: Record<string, number>;
  rounds: number;
  recent: string[];
}

export function loadScores(file = SCORES_FILE): Scoreboard {
  try {
    if (existsSync(file)) return { points: {}, rounds: 0, recent: [], ...(JSON.parse(readFileSync(file, "utf8")) as Partial<Scoreboard>) };
  } catch {
    // Start fresh on a damaged file.
  }
  return { points: {}, rounds: 0, recent: [] };
}

export function saveScores(board: Scoreboard, file = SCORES_FILE): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...board, recent: board.recent.slice(-200) }, null, 2));
}

export function leaderboard(board: Scoreboard, nameOf: (id: string) => string, top = 10): string {
  const rows = Object.entries(board.points).sort((a, b) => b[1] - a[1]).slice(0, top);
  if (!rows.length) return "nobody's scored yet. `/whosaid` to play";
  const medals = ["🥇", "🥈", "🥉"];
  return ["**who said it? leaderboard**", ...rows.map(([id, p], i) => `${medals[i] || `${i + 1}.`} ${nameOf(id)}: ${p}`)].join("\n");
}
