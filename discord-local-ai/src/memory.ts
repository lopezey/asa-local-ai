import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ollama, model } from "./local.ts";

export interface Fact {
  id: number;
  speaker: string;
  text: string;
  addedAt: number;
}

export interface StyleProfile {
  textCount: number;
  lowercaseCount: number;
  noPeriodCount: number;
  emojiCount: number;
  totalTextWords: number;
  vocab: Record<string, number>;
  textSamples: string[];
  voiceSamples: string[];
}

interface StoreData {
  nextFactId: number;
  facts: Fact[];
  styleEnabled: boolean;
  style: StyleProfile;
}

const DEFAULT_DATA_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data", "store.json");

const STOPWORDS = new Set([
  "a","about","above","actually","after","again","all","also","always","am","an","and","any","are","arent",
  "around","as","asa","ask","at","away","back","be","because","been","before","being","best","better","between",
  "both","but","by","call","came","can","cant","chat","come","coming","could","couldnt","day","did","didnt",
  "discord","do","does","doesnt","doing","done","dont","down","each","even","ever","every","everyone","everything",
  "feel","find","first","for","from","game","games","get","getting","give","go","going","gonna","good","got",
  "great","guy","guys","had","has","have","having","he","hed","hell","help","her","here","hers","hey","him",
  "his","how","however","i","id","if","ill","im","in","into","is","isnt","it","its","ive","join","just","keep",
  "know","last","let","lets","like","little","live","long","look","looking","made","make","making","man","many",
  "may","maybe","me","mean","more","most","much","must","my","myself","name","need","never","new","next","nice",
  "no","not","nothing","nova","now","of","off","oh","ok","okay","old","on","once","one","only","or","other",
  "our","out","over","own","people","play","playing","please","put","really","right","said","same","saw","say",
  "saying","see","she","should","shouldnt","since","so","some","someone","something","still","such","sure","take",
  "talk","talking","tell","than","thank","thanks","that","thats","the","their","them","then","there","theres",
  "these","they","theyd","theyll","theyre","thing","things","think","this","those","though","through","time",
  "to","today","too","try","trying","two","up","us","use","used","using","very","voice","wait","want","wanted",
  "was","wasnt","way","we","wed","well","went","were","what","whats","when","where","which","while","who",
  "why","will","with","without","wont","work","would","wouldnt","yeah","yes","yet","you","youd","youll","your",
  "youre","youve"
]);

function emptyStyle(): StyleProfile {
  return {
    textCount: 0,
    lowercaseCount: 0,
    noPeriodCount: 0,
    emojiCount: 0,
    totalTextWords: 0,
    vocab: {},
    textSamples: [],
    voiceSamples: []
  };
}

function defaultStore(): StoreData {
  return { nextFactId: 1, facts: [], styleEnabled: process.env.STYLE_LEARNING !== "false", style: emptyStyle() };
}

export class MemoryStore {
  readonly file: string;
  private data: StoreData;

  constructor(file = process.env.ASA_STORE_PATH || DEFAULT_DATA_FILE) {
    this.file = file;
    this.data = this.load();
  }

  private load(): StoreData {
    try {
      if (!existsSync(this.file)) return defaultStore();
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Partial<StoreData>;
      const style: StyleProfile = { ...emptyStyle(), ...(parsed.style || {}) };
      if (typeof parsed.style?.emojiCount !== "number" && style.textCount > 0 && style.textSamples.length > 0) {
        const withEmoji = style.textSamples.filter(x => /\p{Extended_Pictographic}/u.test(x)).length;
        style.emojiCount = Math.round((withEmoji / style.textSamples.length) * style.textCount);
      }
      return {
        nextFactId: typeof parsed.nextFactId === "number" ? parsed.nextFactId : 1,
        facts: Array.isArray(parsed.facts) ? parsed.facts.slice(-80) : [],
        styleEnabled: typeof parsed.styleEnabled === "boolean" ? parsed.styleEnabled : process.env.STYLE_LEARNING !== "false",
        style
      };
    } catch {
      return defaultStore();
    }
  }

  save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = this.file + ".tmp";
      writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
      renameSync(tmp, this.file);
    } catch (err) {
      console.warn("Could not save memory store:", (err as Error).message);
    }
  }

  listFacts(): Fact[] {
    return [...this.data.facts];
  }

  addFact(speaker: string, rawText: string): Fact | null {
    const clean = sanitizeLine(rawText).slice(0, 220);
    if (clean.length < 4) return null;
    const norm = clean.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
    if (!norm) return null;
    const duplicate = this.data.facts.some(f => {
      const existing = f.text.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
      return existing === norm || (existing.length > 14 && (existing.includes(norm) || norm.includes(existing)));
    });
    if (duplicate) return null;
    const fact: Fact = {
      id: this.data.nextFactId++,
      speaker: speaker.slice(0, 48) || "Friend",
      text: clean,
      addedAt: Date.now()
    };
    this.data.facts.push(fact);
    if (this.data.facts.length > 80) this.data.facts = this.data.facts.slice(-80);
    this.save();
    return fact;
  }

  removeFact(idOrQuery: string): Fact | null {
    const num = Number(idOrQuery.trim().replace(/^#/, ""));
    let idx = Number.isInteger(num) && num > 0 ? this.data.facts.findIndex(f => f.id === num) : -1;
    if (idx < 0) {
      const needle = idOrQuery.trim().toLowerCase();
      if (!needle) return null;
      idx = this.data.facts.findIndex(f => f.text.toLowerCase().includes(needle) || f.speaker.toLowerCase().includes(needle));
    }
    if (idx < 0) return null;
    const [removed] = this.data.facts.splice(idx, 1);
    this.save();
    return removed;
  }

  clearFacts(): number {
    const count = this.data.facts.length;
    this.data.facts = [];
    this.save();
    return count;
  }

  checkExplicitRemember(speaker: string, text: string): Fact | null {
    const m = text.match(/^\s*(?:please\s+)?(?:remember(?:\s+that)?|don'?t\s+forget(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?)\s+(.{5,200})$/i);
    if (!m) return null;
    const body = m[1].trim().replace(/^(?:i\s+am|i'm)\b/i, speaker + " is").replace(/^i\b/i, speaker).replace(/\bmy\b/gi, speaker + "'s");
    return this.addFact(speaker, body);
  }

  memoryPromptSection(botName: string): string {
    if (!this.data.facts.length) return "";
    const recent = this.data.facts.slice(-18).map(f => `- ${f.text} (from ${f.speaker})`).join("\n");
    return `\nThings ${botName} remembers about people in this server (use naturally when relevant, don't force them into every message):\n${recent}`;
  }

  setStyleEnabled(enabled: boolean): void {
    this.data.styleEnabled = enabled;
    this.save();
  }

  get styleEnabled(): boolean {
    return this.data.styleEnabled;
  }

  resetStyle(): void {
    this.data.style = emptyStyle();
    this.save();
  }

  observeUtterance(text: string, medium: "text" | "voice", botName = "Asa", persist = true): boolean {
    if (!this.data.styleEnabled) return false;
    const cleaned = sanitizeStyleSample(text, botName);
    if (!cleaned) return false;
    const words = cleaned.split(/\s+/).filter(Boolean);
    if (words.length < 2 || words.length > 32) return false;

    const s = this.data.style;
    if (medium === "text") {
      s.textCount++;
      s.totalTextWords += words.length;
      const firstAlpha = cleaned.match(/[A-Za-z]/)?.[0];
      if (firstAlpha && firstAlpha === firstAlpha.toLowerCase()) s.lowercaseCount++;
      if (!/[.]$/.test(cleaned)) s.noPeriodCount++;
      if (/\p{Extended_Pictographic}/u.test(text)) s.emojiCount++;
    }

    for (const raw of words) {
      const token = raw.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
      const bare = token.replace(/'/g, "");
      if (bare.length < 2 || bare.length > 16 || /^\d+$/.test(bare)) continue;
      if (STOPWORDS.has(bare) || bare === botName.toLowerCase()) continue;
      s.vocab[token] = (s.vocab[token] || 0) + 1;
    }

    // Cap vocab table so rare typos don't accumulate forever.
    const vocabKeys = Object.keys(s.vocab);
    if (vocabKeys.length > 320) {
      const top = Object.entries(s.vocab).sort((a, b) => b[1] - a[1]).slice(0, 200);
      s.vocab = Object.fromEntries(top);
    }

    if (words.length >= 4 && words.length <= 20) {
      const pool = medium === "text" ? s.textSamples : s.voiceSamples;
      const lower = cleaned.toLowerCase();
      if (!pool.some(x => x.toLowerCase() === lower)) {
        pool.push(cleaned);
        if (pool.length > 36) pool.shift();
      }
    }

    if (persist) this.save();
    return true;
  }

  ingestBatch(messages: string[], medium: "text" | "voice" = "text", botName = "Asa"): number {
    let added = 0;
    for (const m of messages) {
      if (this.observeUtterance(m, medium, botName, false)) added++;
    }
    if (added > 0) this.save();
    return added;
  }

  emojiRate(): number {
    const s = this.data.style;
    return s.textCount >= 5 ? s.emojiCount / s.textCount : 0.08;
  }

  emojiPromptHint(): string {
    if (!this.data.styleEnabled || this.data.style.textCount < 5) return "";
    const pct = Math.round(this.emojiRate() * 100);
    if (pct <= 10) return `\nEmoji habit: this server rarely uses emojis (~${pct}% of messages), so leave emojis off most replies.`;
    if (pct <= 35) return `\nEmoji habit: this server uses emojis sparingly (~${pct}% of messages), never on every reply.`;
    return `\nEmoji habit: this server uses emojis occasionally (~${pct}% of messages).`;
  }

  topSlang(minCount = 3, limit = 14): string[] {
    return Object.entries(this.data.style.vocab)
      .filter(([, count]) => count >= minCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([word]) => word);
  }

  styleSummary(): string {
    const s = this.data.style;
    const avgWords = s.textCount ? (s.totalTextWords / s.textCount).toFixed(1) : "0";
    const lowerPct = s.textCount ? Math.round((s.lowercaseCount / s.textCount) * 100) : 0;
    const noPeriodPct = s.textCount ? Math.round((s.noPeriodCount / s.textCount) * 100) : 0;
    const emojiPct = s.textCount ? Math.round((s.emojiCount / s.textCount) * 100) : 0;
    const slang = this.topSlang(2, 12);
    return [
      `Style learning: ${this.data.styleEnabled ? "ON" : "OFF"}`,
      `Observed text msgs: ${s.textCount} (avg ${avgWords} words, ${lowerPct}% lowercase start, ${noPeriodPct}% no trailing period, ${emojiPct}% with emojis)`,
      `Samples stored: ${s.textSamples.length} text / ${s.voiceSamples.length} voice`,
      slang.length ? `Top group lingo: ${slang.join(", ")}` : "Top group lingo: (keep chatting or run /style scan to learn more)"
    ].join("\n");
  }

  // includeRecent=false drops the latest lines and the slang list. Both come from the last few
  // hundred messages, so they're really the current topics: small models repeat the lines word
  // for word and force the words into every reply. The corpus gives older, on-topic lines instead.
  stylePromptSection(medium: "text" | "voice", includeRecent = true): string {
    if (!this.data.styleEnabled) return "";
    const s = this.data.style;
    const parts: string[] = [];

    if (medium === "text" && s.textCount >= 5) {
      const lowerRatio = s.lowercaseCount / s.textCount;
      const noPeriodRatio = s.noPeriodCount / s.textCount;
      const emojiPct = Math.round((s.emojiCount / s.textCount) * 100);
      const avgWords = Math.max(4, Math.min(22, Math.round(s.totalTextWords / s.textCount)));
      const hints: string[] = [];
      if (lowerRatio >= 0.58) hints.push("type in casual lowercase most of the time");
      if (noPeriodRatio >= 0.65) hints.push("skip stiff periods at the end of short single-line replies");
      if (emojiPct <= 10) hints.push(`use emojis rarely (only ~${emojiPct}% of messages here have one)`);
      else if (emojiPct <= 35) hints.push(`use emojis sparingly (only ~${emojiPct}% of messages here have one, never on every reply)`);
      else hints.push(`use emojis occasionally (~${emojiPct}% of messages here have one)`);
      hints.push(`keep casual banter around ${avgWords} words unless answering a real question`);
      parts.push(`Texting style of this Discord server: ${hints.join(", ")}.`);
    }

    const slang = includeRecent ? this.topSlang(3, 10) : [];
    if (slang.length) {
      parts.push(`Words/slang people in this server actually use (blend in naturally and sparingly when relevant, never force multiple at once): ${slang.join(", ")}.`);
    }

    const pool = medium === "text"
      ? (s.textSamples.length >= 3 ? s.textSamples : s.voiceSamples)
      : (s.voiceSamples.length >= 3 ? s.voiceSamples : s.textSamples);
    if (includeRecent && pool.length >= 3) {
      const picks = pool
        .slice(-6)
        .map(line => line.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .map(line => `  "${line}"`)
        .join("\n");
      if (picks) {
        parts.push(`Real phrasing rhythm from this group (mirror the casual vibe and cadence, NEVER copy these sentences verbatim):\n${picks}`);
      }
    }

    return parts.length ? "\n" + parts.join("\n") : "";
  }
}

export function sanitizeLine(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, "")
    .replace(/<@!?\d+>|data:[^\s]+|<#\d+>|<@&\d+>/g, "")
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeStyleSample(text: string, botName = "Asa"): string {
  if (!text || /^\s*[!/\\]/.test(text)) return "";
  if (/https?:\/\//i.test(text) || /```/.test(text)) return "";
  const stripped = sanitizeLine(text)
    .replace(new RegExp("^@" + botName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b[,:\\s-]*", "i"), "")
    .replace(/<a?:\w+:\d+>/g, "")
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length < 5 || stripped.length > 180) return "";
  return stripped;
}

export const store = new MemoryStore();

let extracting = false;
export async function maybeExtractMemoryFact(speaker: string, text: string): Promise<void> {
  const clean = sanitizeLine(text);
  if (clean.length < 22 || extracting) return;
  if (!/\b(?:i|i'm|im|my|mine|we|our|favorite|fav|main|play|work|live|hate|love|allergic|prefer|birthday|called)\b/i.test(clean)) return;
  extracting = true;
  try {
    const prompt = [
      {
        role: "system",
        content:
          "Extract at most ONE durable personal fact, preference, game main, hobby, or server inside joke about the speaker from their message. " +
          "Ignore temporary chatter, questions, greetings, or generic opinions. " +
          'Reply ONLY with strict JSON: {"fact":"short third-person fact"} or {"fact":null}.'
      },
      { role: "user", content: JSON.stringify({ speaker, said: clean.slice(0, 260) }) }
    ];
    const r = await fetch(ollama + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: prompt,
        stream: false,
        think: false,
        format: "json",
        options: { temperature: 0.1, num_predict: 60, num_ctx: 3072 }
      }),
      signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) return;
    const data = (await r.json()) as { message?: { content?: string } };
    const parsed = JSON.parse(data.message?.content || "{}") as { fact?: string | null };
    if (typeof parsed.fact === "string" && parsed.fact.trim().length >= 8) {
      store.addFact(speaker, parsed.fact.trim());
    }
  } catch {
    // Background memory extraction is best-effort and never interrupts chat.
  } finally {
    extracting = false;
  }
}
