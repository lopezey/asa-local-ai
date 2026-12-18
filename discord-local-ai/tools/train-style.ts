/**
 * Train Asa on exported Discord chat logs (.json from DiscordChatExporter,
 * Discord's account data messages.json, or plain .txt chat logs).
 *
 * Usage:
 *   npm run train-style -- path/to/chat-export.json
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeStyleSample, store } from "../src/memory.ts";
import { textSystemPrompt } from "../src/policy.ts";

interface RawTurn {
  speaker: string;
  text: string;
}

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = resolve(rootDir, "data");
const botName = process.env.BOT_NAME || "Asa";
const baseModel = process.env.OLLAMA_MODEL || "qwen3:4b-instruct";

function parseInput(filePath: string): RawTurn[] {
  const raw = readFileSync(filePath, "utf8");
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    // DiscordChatExporter format: { messages: [{ author: { name, nickname, isBot }, content }] }
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.messages) ? parsed.messages : [];
    const turns: RawTurn[] = [];
    for (const item of list) {
      if (item?.author?.isBot) continue;
      const content = String(item?.content ?? item?.Contents ?? "").trim();
      if (!content) continue;
      const speaker = String(item?.author?.nickname || item?.author?.name || item?.speaker || "Friend").slice(0, 48);
      turns.push({ speaker, text: content });
    }
    return turns;
  }
  // Plain text lines ("Name: message" or one message per line)
  return trimmed
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const m = line.match(/^([^:]{1,32}):\s+(.+)$/);
      return m ? { speaker: m[1].trim(), text: m[2].trim() } : { speaker: "Friend", text: line };
    });
}

const inputArg = process.argv[2];
if (!inputArg) {
  console.error("Usage: npm run train-style -- <path-to-discord-export.json-or-txt>");
  process.exit(1);
}

const fullPath = resolve(process.cwd(), inputArg);
const rawTurns = parseInput(fullPath);
const cleanTurns: RawTurn[] = [];
for (const t of rawTurns) {
  const clean = sanitizeStyleSample(t.text, botName);
  if (clean) cleanTurns.push({ speaker: t.speaker, text: clean });
}

const learned = store.ingestBatch(
  cleanTurns.map(t => t.text),
  "text",
  botName
);

mkdirSync(dataDir, { recursive: true });

// 1. Build ChatML JSONL fine-tuning dataset pairing real back-and-forth exchanges
const jsonlLines: string[] = [];
const sysPrompt = textSystemPrompt(botName);
for (let i = 1; i < cleanTurns.length; i++) {
  const prev = cleanTurns[i - 1];
  const curr = cleanTurns[i];
  if (prev.speaker === curr.speaker && cleanTurns.length > 20) continue;
  jsonlLines.push(
    JSON.stringify({
      messages: [
        { role: "system", content: sysPrompt },
        { role: "user", content: JSON.stringify({ speaker: prev.speaker, said: prev.text }) },
        { role: "assistant", content: curr.text }
      ]
    })
  );
}
const jsonlPath = resolve(dataDir, "discord-finetune.jsonl");
writeFileSync(jsonlPath, jsonlLines.slice(-4000).join("\n") + (jsonlLines.length ? "\n" : ""), "utf8");

// 2. Build an instant custom Ollama Modelfile baked with group style & real few-shot exchanges
const modelfileLines = [
  `FROM ${baseModel}`,
  `PARAMETER temperature 0.68`,
  `PARAMETER top_p 0.9`,
  `PARAMETER repeat_penalty 1.08`,
  `SYSTEM """${sysPrompt}${store.stylePromptSection("text")}"""`
];
const fewShotStart = Math.max(1, cleanTurns.length - 12);
for (let i = fewShotStart; i < cleanTurns.length; i += 2) {
  const prev = cleanTurns[i - 1];
  const curr = cleanTurns[i];
  if (!prev || !curr) break;
  modelfileLines.push(`MESSAGE user ${JSON.stringify(JSON.stringify({ speaker: prev.speaker, said: prev.text }))}`);
  modelfileLines.push(`MESSAGE assistant ${JSON.stringify(curr.text)}`);
}
const modelfilePath = resolve(dataDir, "Modelfile.asa");
writeFileSync(modelfilePath, modelfileLines.join("\n") + "\n", "utf8");

console.log(`Processed ${rawTurns.length} raw messages (${learned} clean style samples learned into data/store.json).`);
console.log(store.styleSummary());
console.log(`\nWrote QLoRA fine-tuning dataset (${jsonlLines.length} pairs): ${jsonlPath}`);
console.log(`Wrote custom Ollama Modelfile: ${modelfilePath}`);
console.log(`Optional: build a custom Ollama model with: ollama create asa-custom -f "${modelfilePath}"`);
