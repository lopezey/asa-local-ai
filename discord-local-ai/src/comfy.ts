import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ollama, model } from "./local.ts";

export interface ImagineIntent {
  mode: "generate" | "reimagine";
  prompt: string;
  isMeme: boolean;
}

export interface VisualPlan {
  scene: string;
  memeTop: string;
  memeBottom: string;
  comment: string;
}

const LEAD_IN =
  /^\s*(?:(?:yo|hey|hi|bro|bruh|dude|ok|okay|pls|please|asa|ah-sa)[,!\s]+)*(?:(?:can|could|would|will)\s+(?:you|u|ya)\s+(?:please\s+|pls\s+)?)?(?:(?:pls|please|go\s+ahead\s+and|try\s+to|help\s+me)\s+)?/i;

const DIRECT_DRAW_VERB =
  /^(?:\/?imagine|draw(?:\s+me|\s+us)?|paint(?:\s+me|\s+us)?|sketch(?:\s+me|\s+us)?|illustrate|photoshop)\b[:\s,-]*(.+)$/is;

const VISUAL_NOUN_PATTERN =
  /^(?:create|make|generate|render|design|cook\s+up|whip\s+up|produce|build|craft|give|gimme|send|show)(?:\s+(?:me|us|him|her|them))?\s+(?:(?:a|an|some|the|another|one)\s+)?(?:[\w-]+\s+){0,3}?(meme|image|img|pic|picture|photo|photograph|sticker|art|artwork|drawing|painting|sketch|illustration|poster|wallpaper|banner|pfp|avatar|icon|logo|cartoon|comic|portrait|render|graphic|thumbnail)\b(.*)$/is;

const NON_VISUAL_EXCLUSION =
  /\b(?:what|who|where|why|how|when|explain|describe|read|translate)\b.*\b(?:this|that)\s+(?:meme|image|pic|picture|photo)\b/i;

const RESTYLE_VERB =
  /\b(?:reimagine|restyle|photoshop|turn\s+(?:this|it|him|her|them)\s+into|make\s+(?:this|it|him|her|them)\s+(?:look\s+like\s+)?|edit\s+(?:this|the\s+(?:image|pic|photo|meme))|change\s+the\s+(?:background|style|outfit|color)|swap\s+the|remove\s+the|put\s+(?:him|her|them|this|it)\s+(?:in|on)|add\s+.{2,40}\s+to\s+(?:this|it|him|her)|in\s+(?:anime|cyberpunk|pixel\s*art|watercolor|oil\s+painting|3d|gta|studio\s+ghibli|cartoon|realistic)\s+style)\b/i;

export function parseImagineIntent(text: string, hasSourceImage: boolean): ImagineIntent | null {
  const trimmed = text.trim();
  if (!trimmed || NON_VISUAL_EXCLUSION.test(trimmed)) return null;
  const whole = matchIntent(trimmed, hasSourceImage);
  if (whole) return whole.intent;
  // "who's the most broke person in here. Generate an image": the ask is its own sentence after
  // the subject. A bare "generate an image" draws what the whole message is about.
  const sentences = trimmed.split(/(?<=[.!?])\s+|\n+/).map(x => x.trim()).filter(Boolean);
  if (sentences.length < 2) return null;
  for (const sentence of sentences) {
    const hit = matchIntent(sentence, hasSourceImage);
    if (!hit) continue;
    return hit.subjectless ? { ...hit.intent, prompt: trimmed.slice(0, 420) } : hit.intent;
  }
  return null;
}

function matchIntent(trimmed: string, hasSourceImage: boolean): { intent: ImagineIntent; subjectless?: boolean } | null {
  if (NON_VISUAL_EXCLUSION.test(trimmed)) return null;

  const core = trimmed.replace(LEAD_IN, "").trim();
  const drawMatch = core.match(DIRECT_DRAW_VERB);
  if (drawMatch && drawMatch[1].trim().length >= 2) {
    const body = drawMatch[1].trim().slice(0, 420);
    return { intent: {
      mode: hasSourceImage ? "reimagine" : "generate",
      prompt: body,
      isMeme: /\bmeme\b|\bsaying\s+["']?.+/i.test(trimmed)
    } };
  }

  const nounMatch = core.match(VISUAL_NOUN_PATTERN);
  if (nounMatch) {
    const noun = nounMatch[1].toLowerCase();
    const rest = (nounMatch[2] || "").trim();
    // "GENERATE AN IMAGE!" names no subject: draw what the conversation is about (the planner gets it).
    if (noun !== "meme" && !rest.replace(/[^\p{L}\p{N}]+/gu, "")) {
      return { intent: { mode: "generate", prompt: core.slice(0, 420), isMeme: false }, subjectless: true };
    }
    const cleanedPrompt = (noun === "meme" ? `${noun} ${rest}` : rest.replace(/^(?:of|about|with|showing|featuring|where)\s+/i, "") || core)
      .trim()
      .slice(0, 420);
    if (cleanedPrompt.length >= 2) {
      return { intent: {
        mode: hasSourceImage ? "reimagine" : "generate",
        prompt: cleanedPrompt,
        isMeme: noun === "meme" || /\bsaying\s+["']?.+/i.test(trimmed)
      } };
    }
  }

  if (hasSourceImage && RESTYLE_VERB.test(trimmed)) {
    if (/^(?:what|who|where|why|how|when|is\s+this|does\s+this|can\s+you\s+read)\b/i.test(trimmed)) {
      return null;
    }
    return { intent: {
      mode: "reimagine",
      prompt: trimmed.slice(0, 420),
      isMeme: /\bmeme\b|\bsaying\s+["']?.+/i.test(trimmed)
    } };
  }

  if (LOOK_FOLLOWUP.test(trimmed) || BARE_REFERENCE.test(trimmed)) {
    return { intent: { mode: hasSourceImage ? "reimagine" : "generate", prompt: trimmed.slice(0, 420), isMeme: /\bmeme\b/i.test(trimmed) }, subjectless: BARE_REFERENCE.test(trimmed) };
  }
  return null;
}

// Follow-ups that ask for a picture without saying "picture": "generate how that would look",
// "show me what he'd look like with a beard". Not "show me how to look good".
const LOOK_FOLLOWUP =
  /\b(?:generate|render|draw|create|make|show(?:\s+(?:me|us))?|visuali[sz]e|imagine)\b[^.?!]{0,40}?\b(?:how|what)\b(?!\s+to\b)[^.?!]{0,50}?\blook(?:s|ed)?\b/i;
// "generate that", "can u render it": the whole message is the verb and a pointer back.
const BARE_REFERENCE =
  /^(?:(?:can|could|would|will)\s+(?:you|u|ya)\s+)?(?:pls\s+|please\s+)?(?:generate|render|draw|visuali[sz]e|make|create|show(?:\s+(?:me|us))?)\s+(?:that|it|this|him|her|them|those)\s*[.!?]*$/i;

/** The last few chat turns as plain lines, so the image planner knows what "that" or "him" means. */
export function conversationContext(turns: { role: string; content: string }[], botName: string, max = 6): string {
  return turns
    .slice(-max)
    .map(t => {
      if (t.role === "assistant") return `${botName}: ${t.content.slice(0, 300)}`;
      try {
        const p = JSON.parse(t.content) as { speaker?: string; said?: string; picture_they_shared?: string };
        return `${p.speaker || "someone"}: ${(p.said || "").slice(0, 300)}${p.picture_they_shared ? ` [picture: ${p.picture_they_shared}]` : ""}`;
      } catch {
        return `someone: ${t.content.slice(0, 300)}`;
      }
    })
    .join("\n");
}

const VISUAL_REQUEST_WORD =
  /\b(?:\/?imagine|draw|paint|sketch|illustrate|photoshop|meme|image|img|pic|pics|picture|photo|pfp|avatar|sticker|art|artwork|drawing|painting|wallpaper|poster|banner|logo|cartoon|comic|portrait|selfie)s?\b/i;

/** Whether a chat message asks for a picture at all. The chat model may only attach an image when this is true. */
export function asksForVisual(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || NON_VISUAL_EXCLUSION.test(trimmed)) return false;
  return VISUAL_REQUEST_WORD.test(trimmed) || LOOK_FOLLOWUP.test(trimmed) || BARE_REFERENCE.test(trimmed);
}

export function extractEmbeddedImagine(replyText: string): {
  cleanReply: string;
  scene: string;
  memeTop: string;
  memeBottom: string;
} | null {
  let text = replyText;
  let scene = "";
  let memeTop = "";
  let memeBottom = "";

  const tagMatch = text.match(/\[\[\s*IMAGINE\s*:\s*([^\]]+?)\s*\]\]/i);
  if (tagMatch) {
    scene = tagMatch[1].trim();
    text = text.replace(/\[\[\s*IMAGINE\s*:[^\]]*\]\]/gi, "").trim();
  }

  const memeMatch = text.match(/\[\[\s*MEME\s*:\s*([^\]]+?)\s*\]\]/i);
  if (memeMatch) {
    const rawMeme = memeMatch[1].trim();
    if (rawMeme.includes("|")) {
      const [t, ...b] = rawMeme.split("|");
      memeTop = (t || "").trim();
      memeBottom = b.join("|").trim();
    } else {
      memeBottom = rawMeme;
    }
    text = text.replace(/\[\[\s*MEME\s*:[^\]]*\]\]/gi, "").trim();
  }

  // Catch accidental roleplay like *image of frank in a suit...* and turn it into a REAL image!
  if (!scene) {
    const roleplayMatch = text.match(/(?:^|\n)\s*(?:\*|\[)\s*(?:image|picture|photo|meme|drawing|scene)\s+(?:of|showing|:)\s+([^*\n\]]{8,260})(?:\*|\])\s*(?:$|\n)/i);
    if (roleplayMatch) {
      scene = roleplayMatch[1].trim();
      text = text.replace(roleplayMatch[0], "\n").trim();
    }
  }

  if (!scene) return null;
  return {
    cleanReply: text.replace(/\n{3,}/g, "\n\n").trim(),
    scene,
    memeTop,
    memeBottom
  };
}

function fallbackPlan(rawRequest: string, isMeme: boolean): VisualPlan {
  const sayingMatch = rawRequest.match(/\b(?:saying|that\s+says|captioned|with\s+(?:the\s+)?(?:caption|text))\s+["'“”]?([^"'“”\n]{2,100})["'“”]?$/i);
  const memeBottom = sayingMatch ? sayingMatch[1].trim() : "";
  const stripped = rawRequest
    .replace(LEAD_IN, "")
    .replace(/\b(?:saying|that\s+says|captioned|with\s+(?:the\s+)?(?:caption|text))\s+["'“”]?[^"'“”\n]+["'“”]?$/i, "")
    .replace(/^(?:create|make|generate|draw|paint|sketch|render|show\s+me|gimme)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:funny\s+)?(?:meme|image|pic|picture|photo)(?:\s+(?:of|about))?\s*/i, "")
    .trim();
  const scene = stripped
    ? (isMeme ? `funny dramatic reaction meme photo of ${stripped}, expressive, hilarious visual comedy` : stripped)
    : "funny dramatic reaction meme photo of an exhausted guy staring at camera surrounded by chaos, cinematic lighting";
  return { scene, memeTop: "", memeBottom, comment: "" };
}

export async function planVisualRequest(rawRequest: string, isMeme: boolean, signal?: AbortSignal, context = ""): Promise<VisualPlan> {
  const fb = fallbackPlan(rawRequest, isMeme);
  try {
    const sys =
      "You convert a Discord user's image or meme request into a JSON render plan for Stable Diffusion XL + Impact meme caption overlay. " +
      "Rules:\n" +
      '1. "scene": A vivid, concrete visual description of what appears in the picture (20-45 words). NEVER ask Stable Diffusion to render words/letters inside "scene". If they asked for a meme about someone/something (e.g. "frank is fat"), invent a hilarious, exaggerated visual scene that fits the joke.\n' +
      '2. "meme_top" and "meme_bottom": Classic meme overlay text ONLY if the user asked for a meme or asked for the image to say specific words (put single-line captions in "meme_bottom"). Leave BOTH empty "" for normal non-meme art/photos.\n' +
      '3. "comment": A short 2-8 word casual lowercase Discord comment reacting to it (no emojis spam, no *image of* descriptions).\n' +
      '5. Keep it safe for work: everyone fully clothed, no nudity, no sexual or suggestive poses, no focus on bodies.\n' +
      '4. If the request points back at the conversation ("that", "it", "him", "her", "this"), build the scene from what the conversation says.\n' +
      'Reply ONLY with strict JSON: {"scene":"...","meme_top":"","meme_bottom":"","comment":"..."}';
    const r = await fetch(ollama + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: sys },
          {
            role: "user",
            content: context
              ? `Recent conversation (use it to work out what the request refers to):\n${context}\n\nRequest: ${rawRequest.slice(0, 420)}`
              : rawRequest.slice(0, 420)
          }
        ],
        stream: false,
        think: false,
        format: "json",
        options: { temperature: 0.7, num_predict: 180, num_ctx: 3072 }
      }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000)
    });
    if (!r.ok) return fb;
    const data = (await r.json()) as { message?: { content?: string } };
    const parsed = JSON.parse(data.message?.content || "{}") as {
      scene?: string;
      meme_top?: string;
      meme_bottom?: string;
      comment?: string;
    };
    const rawScene = typeof parsed.scene === "string" && parsed.scene.trim().length >= 6 ? parsed.scene.trim() : fb.scene;
    // SDXL garbles lettering, so strip quoted words and signs/captions from the scene; real text goes in the overlay.
    const scene = rawScene
      .replace(/["“”'][^"“”']{1,60}["“”']/g, "")
      .replace(/,?\s*(?:with\s+)?(?:an?\s+)?(?:giant\s+|big\s+)?[\w\s]{0,20}?(?:sign|banner|balloon|caption|speech bubble|text|label|poster)s?\b[^,.]*(?:reading|saying|that says|with the words)?[^,.]*/gi, "")
      .replace(/\s+(?:says|saying|reading)\s*(?=[,.]|$)/gi, "")
      .replace(/\s{2,}/g, " ")
      .replace(/\s+([,.])/g, "$1")
      .trim() || fb.scene;
    let memeTop = typeof parsed.meme_top === "string" ? parsed.meme_top.trim() : "";
    let memeBottom = typeof parsed.meme_bottom === "string" ? parsed.meme_bottom.trim() : "";
    if (!memeTop && !memeBottom && fb.memeBottom) memeBottom = fb.memeBottom;
    if (!isMeme && !fb.memeBottom) {
      memeTop = "";
      memeBottom = "";
    }
    const comment = typeof parsed.comment === "string" ? parsed.comment.trim().slice(0, 140) : "";
    return { scene, memeTop, memeBottom, comment };
  } catch {
    return fb;
  }
}

const comfyUrl = (process.env.COMFYUI_URL || "http://127.0.0.1:8188").replace(/\/+$/, "");
const checkpoint = process.env.COMFYUI_CHECKPOINT || "sd_xl_base_1.0.safetensors";
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const memeScript = resolve(rootDir, "tools", "meme_caption.py");

function findComfyPortableDir(): string | null {
  const candidates = [
    process.env.COMFYUI_DIR || "",
    resolve(rootDir, "..", "..", "ComfyUI_windows_portable"),
    resolve(rootDir, "..", "ComfyUI_windows_portable")
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(resolve(dir, "python_embeded", "python.exe")) && existsSync(resolve(dir, "ComfyUI", "main.py"))) {
      return dir;
    }
  }
  return null;
}

export function applyMemeCaption(pngBytes: Buffer, top: string, bottom: string): Buffer {
  if (!top.trim() && !bottom.trim()) return pngBytes;
  const dir = findComfyPortableDir();
  const venvPy = resolve(rootDir, ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
  const py = dir
    ? resolve(dir, "python_embeded", "python.exe")
    : existsSync(venvPy) ? venvPy : (process.platform === "win32" ? "python" : "python3");
  if (!existsSync(memeScript)) return pngBytes;
  const res = spawnSync(py, [memeScript, top.trim(), bottom.trim()], {
    input: pngBytes,
    maxBuffer: 25 * 1024 * 1024,
    timeout: 10000,
    windowsHide: true
  });
  if (res.status === 0 && res.stdout && res.stdout.length > 100) {
    return Buffer.from(res.stdout);
  }
  return pngBytes;
}

let comfyChild: ChildProcess | undefined;
let comfyStarting: Promise<boolean> | undefined;
process.on("exit", () => {
  if (comfyChild) comfyChild.kill();
});

async function comfyOnline(): Promise<boolean> {
  try {
    const r = await fetch(comfyUrl + "/system_stats", { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

export async function ensureComfyUI(): Promise<boolean> {
  if (process.env.COMFYUI_ENABLED === "false") return false;
  if (await comfyOnline()) return true;
  if (comfyStarting) return comfyStarting;

  comfyStarting = (async () => {
    const dir = findComfyPortableDir();
    if (!dir) return false;
    const parsed = new URL(comfyUrl);
    if (!["127.0.0.1", "localhost"].includes(parsed.hostname)) return false;

    const py = resolve(dir, "python_embeded", "python.exe");
    const port = parsed.port || "8188";
    const logDir = resolve(rootDir, "data");
    mkdirSync(logDir, { recursive: true });
    const logFd = openSync(resolve(logDir, "comfyui.log"), "w");
    console.log("Starting local ComfyUI on " + comfyUrl + " (log: data/comfyui.log)...");
    // No --enable-dynamic-vram: on ROCm Windows it left a long-running ComfyUI returning the same stale, garbled image for every prompt.
    comfyChild = spawn(
      py,
      [
        "-s",
        "ComfyUI\\main.py",
        "--windows-standalone-build",
        "--disable-pinned-memory",
        "--disable-auto-launch",
        "--listen",
        "127.0.0.1",
        "--port",
        port
      ],
      { cwd: dir, stdio: ["ignore", logFd, logFd], windowsHide: true }
    );
    closeSync(logFd);
    comfyChild.on("exit", () => {
      comfyChild = undefined;
    });

    for (let i = 0; i < 120; i++) {
      if (!comfyChild || comfyChild.exitCode !== null) return false;
      await delay(1000);
      if (await comfyOnline()) return true;
    }
    return false;
  })().finally(() => {
    comfyStarting = undefined;
  });

  return comfyStarting;
}

async function uploadComfyImage(imageBytes: Buffer): Promise<string> {
  const form = new FormData();
  const filename = `asa-input-${Date.now()}.png`;
  form.append("image", new Blob([new Uint8Array(imageBytes)], { type: "image/png" }), filename);
  form.append("overwrite", "true");
  const r = await fetch(comfyUrl + "/upload/image", {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) throw Error("ComfyUI image upload failed (" + r.status + ")");
  const data = (await r.json()) as { name?: string };
  if (!data.name) throw Error("ComfyUI upload returned no filename");
  return data.name;
}

export function buildComfyWorkflow(opts: {
  prompt: string;
  uploadedImage?: string;
  denoise?: number;
  seed?: number;
}): Record<string, unknown> {
  const seed = opts.seed ?? Math.floor(Math.random() * 2_000_000_000);
  const positive = `${opts.prompt}, detailed, sharp focus, high quality, natural lighting`;
  const negative = "nsfw, nude, naked, nudity, nipples, genitals, sexual, suggestive, cleavage, lingerie, underwear, swimsuit, blurry, low quality, distorted, deformed, extra limbs, bad anatomy, watermark, signature, ugly, text, letters, words, writing, captions, signs, speech bubble, typography, logo";

  const graph: Record<string, unknown> = {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: checkpoint }
    },
    "2": {
      class_type: "CLIPTextEncode",
      inputs: { text: positive, clip: ["1", 1] }
    },
    "3": {
      class_type: "CLIPTextEncode",
      inputs: { text: negative, clip: ["1", 1] }
    }
  };

  if (opts.uploadedImage) {
    graph["4"] = {
      class_type: "LoadImage",
      inputs: { image: opts.uploadedImage }
    };
    graph["5"] = {
      class_type: "ImageScale",
      inputs: {
        image: ["4", 0],
        upscale_method: "lanczos",
        width: 896,
        height: 896,
        crop: "center"
      }
    };
    graph["6"] = {
      class_type: "VAEEncode",
      inputs: { pixels: ["5", 0], vae: ["1", 2] }
    };
  } else {
    graph["6"] = {
      class_type: "EmptyLatentImage",
      inputs: { width: 896, height: 896, batch_size: 1 }
    };
  }

  graph["7"] = {
    class_type: "KSampler",
    inputs: {
      seed,
      steps: opts.uploadedImage ? 14 : 15,
      cfg: 6.5,
      sampler_name: "dpmpp_2m",
      scheduler: "karras",
      denoise: opts.uploadedImage ? opts.denoise ?? 0.68 : 1.0,
      model: ["1", 0],
      positive: ["2", 0],
      negative: ["3", 0],
      latent_image: ["6", 0]
    }
  };
  graph["8"] = {
    class_type: "VAEDecode",
    inputs: { samples: ["7", 0], vae: ["1", 2] }
  };
  graph["9"] = {
    class_type: "SaveImage",
    inputs: { filename_prefix: "AsaDiscord", images: ["8", 0] }
  };

  return graph;
}

/** Hash of a PNG's pixel data (IDAT chunks), ignoring the prompt metadata ComfyUI writes into each file. */
export function pngPixelHash(png: Buffer): string | null {
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) return null;
  const hash = createHash("sha1");
  let found = false;
  for (let off = 8; off + 12 <= png.length; ) {
    const len = png.readUInt32BE(off);
    const type = png.toString("latin1", off + 4, off + 8);
    if (type === "IDAT") {
      hash.update(png.subarray(off + 8, off + 8 + len));
      found = true;
    }
    if (type === "IEND") break;
    off += 12 + len;
  }
  return found ? hash.digest("hex") : null;
}

let lastPixelHash: string | null = null;

type ComfyImageOpts = {
  prompt: string;
  sourceImage?: Buffer;
  denoise?: number;
  memeTop?: string;
  memeBottom?: string;
  signal?: AbortSignal;
};

export type ImageBackend = "auto" | "comfyui" | "pollinations" | "sd-turbo" | "off";

export function resolveImageBackend(): ImageBackend {
  const raw = (process.env.IMAGE_BACKEND || "auto").trim().toLowerCase();
  if (raw === "comfyui" || raw === "pollinations" || raw === "sd-turbo" || raw === "off") return raw;
  if (process.env.COMFYUI_ENABLED === "false") return "pollinations";
  return "auto";
}

// Asa never makes sexual or nude pictures, of anyone or any character: no nudity, no lingerie or
// swimwear shots, no "oiled up". Checked on the request and again on the planned scene.
const SEXUAL_IMAGE =
  /\b(?:nude|nudes|nudity|naked|nsfw|topless|bottomless|undress(?:ed|ing)?|lingerie|underwear|panties|thong|bikini|swimsuit|bra|sexy|sexual|sex|seductive|sultry|lewd|hentai|ecchi|porn\w*|r34|rule\s*34|erotic\w*|sensual|horny|boobs?|tits|titties|breasts?|cleavage|nipples?|ass|butt|booty|thicc|oiled|oily|oil(?:ed)?\s+up|glistening|stripp?(?:er|ing)|twerk\w*|onlyfans|fetish|bdsm|kinky|spread\s+legs|in\s+bed\s+(?:with|together))\b/i;

export function sexualImageRequest(text: string): boolean {
  return SEXUAL_IMAGE.test(text);
}

/** Thrown when a picture would be sexual. Callers decline in her own words. */
export class ImageRefusedError extends Error {}

/** Thrown when the image service is on cooldown, so callers can say so in a human way. */
export class ImageCooldownError extends Error {}

// Without a key, Pollinations allows one image every 45 seconds per network and answers 402
// otherwise. Requests go one at a time, and a 402 waits out its Retry-After before trying again.
let pollinationsChain: Promise<unknown> = Promise.resolve();
const POLLINATIONS_MAX_WAIT_S = 60;

function generatePollinationsImage(opts: ComfyImageOpts): Promise<Buffer> {
  const run = pollinationsChain.then(() => pollinationsRequest(opts));
  pollinationsChain = run.catch(() => {});
  return run;
}

async function pollinationsRequest(opts: ComfyImageOpts): Promise<Buffer> {
  const key = (process.env.POLLINATIONS_API_KEY || "").trim();
  for (let attempt = 0; ; attempt++) {
    const seed = Math.floor(Math.random() * 2_000_000_000);
    const url =
      "https://image.pollinations.ai/prompt/" +
      encodeURIComponent(opts.prompt) +
      `?width=1024&height=1024&nologo=true&safe=true&seed=${seed}`;
    const sig = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000);
    const r = await fetch(url, { signal: sig, headers: key ? { Authorization: `Bearer ${key}` } : {} });
    if (r.status === 402 || r.status === 429) {
      const wait = Number(r.headers.get("retry-after")) || 45;
      await r.body?.cancel().catch(() => {});
      if (attempt >= 2 || wait > POLLINATIONS_MAX_WAIT_S) {
        throw new ImageCooldownError(`Pollinations free limit hit (retry in ${wait}s). Set POLLINATIONS_API_KEY to remove it.`);
      }
      console.warn(`Pollinations free limit hit; retrying in ${wait}s.`);
      await delay((wait + 1) * 1000, undefined, { signal: opts.signal });
      continue;
    }
    if (!r.ok) throw Error(`Pollinations returned HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 1000) throw Error("Pollinations returned an empty image.");
    return applyMemeCaption(buf, opts.memeTop || "", opts.memeBottom || "");
  }
}

async function generateSdTurboImage(opts: ComfyImageOpts): Promise<Buffer> {
  const speechUrl = (process.env.SPEECH_URL || ("http://127.0.0.1:" + (process.env.SPEECH_PORT || "8765"))).replace(/\/+$/, "");
  const sig = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000);
  const r = await fetch(speechUrl + "/imagine", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: opts.prompt }),
    signal: sig
  });
  if (!r.ok) {
    const errText = await r.text().catch(() => "");
    throw Error(errText || `Local SD-Turbo failed (HTTP ${r.status})`);
  }
  const rawPng = Buffer.from(await r.arrayBuffer());
  return applyMemeCaption(rawPng, opts.memeTop || "", opts.memeBottom || "");
}

export async function generateComfyImage(opts: ComfyImageOpts): Promise<Buffer> {
  if (sexualImageRequest(opts.prompt)) throw new ImageRefusedError("Refused a sexual image prompt.");
  const backend = resolveImageBackend();
  if (backend === "off") {
    throw Error("Image generation is disabled (IMAGE_BACKEND=off).");
  }
  if (backend === "pollinations") {
    return generatePollinationsImage(opts);
  }
  if (backend === "sd-turbo") {
    return generateSdTurboImage(opts);
  }
  if (backend === "auto" && !(await ensureComfyUI())) {
    return generatePollinationsImage(opts);
  }

  const first = await renderComfyImage(opts);
  if (first.pixelHash === null || first.pixelHash !== lastPixelHash) {
    lastPixelHash = first.pixelHash;
    return first.png;
  }
  // Same pixels as the last render despite a new random seed: ComfyUI is stuck returning a stale GPU buffer.
  console.error("ComfyUI returned the same image twice in a row; restarting it.");
  if (!comfyChild) {
    throw Error("ComfyUI keeps returning the same broken image. Restart ComfyUI and try again.");
  }
  const stuck = comfyChild;
  stuck.kill();
  for (let i = 0; i < 20 && (await comfyOnline()); i++) await delay(500);
  const retry = await renderComfyImage(opts);
  if (retry.pixelHash !== null && retry.pixelHash === first.pixelHash) {
    throw Error("ComfyUI keeps returning the same broken image even after a restart.");
  }
  lastPixelHash = retry.pixelHash;
  return retry.png;
}

async function renderComfyImage(opts: ComfyImageOpts): Promise<{ png: Buffer; pixelHash: string | null }> {
  const ready = await ensureComfyUI();
  if (!ready) {
    throw Error("ComfyUI isn't reachable at " + comfyUrl + " (check ComfyUI_windows_portable).");
  }

  const uploadedImage = opts.sourceImage ? await uploadComfyImage(opts.sourceImage) : undefined;
  const workflow = buildComfyWorkflow({
    prompt: opts.prompt,
    uploadedImage,
    denoise: opts.denoise
  });

  const submitRes = await fetch(comfyUrl + "/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: workflow }),
    signal: opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)
  });
  if (!submitRes.ok) throw Error("ComfyUI prompt submission failed (" + submitRes.status + ")");
  const submitted = (await submitRes.json()) as { prompt_id?: string };
  const promptId = submitted.prompt_id;
  if (!promptId) throw Error("ComfyUI returned no prompt_id");

  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    opts.signal?.throwIfAborted();
    await delay(750);
    const histRes = await fetch(comfyUrl + "/history/" + encodeURIComponent(promptId), {
      signal: AbortSignal.timeout(6000)
    });
    if (!histRes.ok) continue;
    const hist = (await histRes.json()) as Record<
      string,
      {
        status?: { status_str?: string; completed?: boolean };
        outputs?: Record<string, { images?: { filename: string; subfolder?: string; type?: string }[] }>;
      }
    >;
    const entry = hist[promptId];
    if (!entry) continue;
    if (entry.status?.status_str === "error") throw Error("ComfyUI generation reported an error.");
    const images = entry.outputs?.["9"]?.images;
    if (images && images.length > 0) {
      const img = images[0];
      const viewParams = new URLSearchParams({
        filename: img.filename,
        subfolder: img.subfolder || "",
        type: img.type || "output"
      });
      const viewRes = await fetch(comfyUrl + "/view?" + viewParams.toString(), {
        signal: AbortSignal.timeout(15000)
      });
      if (!viewRes.ok) throw Error("Could not fetch rendered ComfyUI image");
      const rawPng = Buffer.from(await viewRes.arrayBuffer());
      return {
        png: applyMemeCaption(rawPng, opts.memeTop || "", opts.memeBottom || ""),
        pixelHash: pngPixelHash(rawPng)
      };
    }
  }
  throw Error("Image generation timed out after 3 minutes.");
}
