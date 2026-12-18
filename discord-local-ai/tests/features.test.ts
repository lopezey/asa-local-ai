import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../src/memory.ts";
import {
  needsWebSearch,
  cleanSearchQuery,
  parseDdgHtml,
  pcm24kToWav,
  wantsVoiceNoteReply,
  isImageAttachment,
  isAudioAttachment
} from "../src/media.ts";
import { parseImagineIntent, buildComfyWorkflow, extractEmbeddedImagine, asksForVisual, pngPixelHash } from "../src/comfy.ts";

test("persistent memory saves, deduplicates, recalls, and forgets facts", () => {
  const dir = mkdtempSync(join(tmpdir(), "asa-mem-"));
  try {
    const store = new MemoryStore(join(dir, "store.json"));
    const explicit = store.checkExplicitRemember("Eder", "remember that I main Jett on Ascent");
    assert.ok(explicit);
    assert.match(explicit.text, /Eder mains? Jett|Eder main Jett/i);
    // Duplicate rejected
    assert.equal(store.addFact("Eder", explicit.text), null);

    const second = store.addFact("Alex", "hates Pineapple on pizza");
    assert.ok(second);
    assert.equal(store.listFacts().length, 2);

    const section = store.memoryPromptSection("Asa");
    assert.match(section, /Jett/);
    assert.match(section, /Pineapple/);

    const removed = store.removeFact("#1");
    assert.equal(removed?.id, 1);
    assert.equal(store.listFacts().length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("style learner captures Discord lowercase habits, missing periods, and recurring slang", () => {
  const dir = mkdtempSync(join(tmpdir(), "asa-style-"));
  try {
    const store = new MemoryStore(join(dir, "store.json"));
    const count = store.ingestBatch(
      [
        "nah bro we are lowkey cooked if they rush b",
        "wait lowkey that clutch was insane fr",
        "nah he is inting again fr",
        "lowkey best match we played all week",
        "bet queue it back up right now",
        "bro that lobby was cooked fr"
      ],
      "text",
      "Asa"
    );
    assert.equal(count, 6);
    const slang = store.topSlang(3, 10);
    assert.ok(slang.includes("lowkey"));
    assert.ok(slang.includes("fr"));
    const prompt = store.stylePromptSection("text");
    assert.match(prompt, /lowercase/i);
    assert.match(prompt, /lowkey/);
    assert.match(prompt, /use emojis rarely/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("web search trigger, query cleanup, and DuckDuckGo HTML parsing", () => {
  assert.equal(needsWebSearch("look up the latest Valorant patch notes"), true);
  assert.equal(needsWebSearch("who won the game in 2026"), true);
  assert.equal(needsWebSearch("whos ur favorite marvel rivals character"), true);
  assert.equal(needsWebSearch("yo how are you"), false);
  assert.equal(cleanSearchQuery("hey please look up Elden Ring DLC price?"), "Elden Ring DLC price");
  assert.equal(cleanSearchQuery("whos ur favorite jujutsu kaisen character"), "jujutsu kaisen character");

  const sampleHtml = `
    <div class="result__body">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpatch">Patch <b>9.10</b> Notes</a>
      <a class="result__snippet">Agent balance updates &amp; map changes.</a>
    </div>`;
  const parsed = parseDdgHtml(sampleHtml);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].url, "https://example.com/patch");
  assert.equal(parsed[0].title, "Patch 9.10 Notes");
  assert.equal(parsed[0].snippet, "Agent balance updates & map changes.");
});

test("voice note WAV encoding and attachment detection", () => {
  const pcm = Buffer.alloc(4800);
  const wav = pcm24kToWav(pcm, 24000);
  assert.equal(wav.length, 4844);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(24), 24000);

  assert.equal(isImageAttachment("image/png", "shot.png"), true);
  assert.equal(isAudioAttachment("audio/ogg", "voice-message.ogg"), true);
  assert.equal(wantsVoiceNoteReply("hey", true), true);
  assert.equal(wantsVoiceNoteReply("send a voice note roasting him", false), true);
  assert.equal(wantsVoiceNoteReply("what do you think?", false), false);
});

test("ComfyUI /imagine and conversational restyle intent detection + workflow graphs", () => {
  assert.equal(parseImagineIntent("imagine a cat wearing a headset", false)?.prompt, "a cat wearing a headset");
  assert.equal(parseImagineIntent("draw me a neon dragon", false)?.prompt, "a neon dragon");
  assert.equal(parseImagineIntent("turn this into anime style", true)?.mode, "reimagine");
  // Natural requests like the one that failed in Discord
  const meme = parseImagineIntent("can u create a meme saying frank is fat", false);
  assert.ok(meme);
  assert.equal(meme.isMeme, true);
  assert.ok(parseImagineIntent("yo make me a pfp of a frog in a hoodie", false));
  assert.equal(parseImagineIntent("what does this meme mean", true), null);
  assert.equal(parseImagineIntent("how was your day", false), null);
  // Roleplayed fake images get converted to real renders
  const emb = extractEmbeddedImagine("frank is fat\n*image of frank in a suit melting into cheese*\nlol");
  assert.ok(emb);
  assert.match(emb.scene, /frank in a suit/);
  const tag = extractEmbeddedImagine("ok bet [[IMAGINE: a frog in a hoodie]] [[MEME: when the | code works]]");
  assert.equal(tag?.memeTop, "when the");
  assert.equal(tag?.memeBottom, "code works");
  // Embedded image tags are only honored when the user actually asked for a picture
  for (const casual of ["true what is that", "make a choice ngr", "asuka or rei", "what does this meme mean"]) {
    assert.equal(asksForVisual(casual), false, casual);
  }
  for (const ask of ["generate an image", "send a pic of ur setup", "make a meme about frank", "draw us a frog", "gimme a pfp"]) {
    assert.equal(asksForVisual(ask), true, ask);
  }
  // Vision questions on an attached image must go to vision model, NOT image restyling
  assert.equal(parseImagineIntent("what style is this painting?", true), null);
  assert.equal(parseImagineIntent("read what the scoreboard says", true), null);

  // Stale-render detection compares pixel data only, not the per-render prompt metadata
  const chunk = (type: string, data: string) => {
    const body = Buffer.from(data, "latin1");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    return Buffer.concat([len, Buffer.from(type, "latin1"), body, Buffer.alloc(4)]);
  };
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const png = (meta: string, pixels: string) =>
    Buffer.concat([sig, chunk("IHDR", "hdr"), chunk("tEXt", meta), chunk("IDAT", pixels), chunk("IEND", "")]);
  assert.equal(pngPixelHash(png("prompt=apple", "AAAA")), pngPixelHash(png("prompt=cat", "AAAA")));
  assert.notEqual(pngPixelHash(png("prompt=apple", "AAAA")), pngPixelHash(png("prompt=apple", "BBBB")));
  assert.equal(pngPixelHash(Buffer.from("not a png")), null);

  const txtGraph = buildComfyWorkflow({ prompt: "sunset mountain", seed: 42 });
  assert.equal((txtGraph["6"] as { class_type: string }).class_type, "EmptyLatentImage");

  const imgGraph = buildComfyWorkflow({ prompt: "cyberpunk city", uploadedImage: "in.png", seed: 42 });
  assert.equal((imgGraph["4"] as { class_type: string }).class_type, "LoadImage");
  assert.equal((imgGraph["6"] as { class_type: string }).class_type, "VAEEncode");
});
