import prism from "prism-media";
import { Readable } from "node:stream";
import { downsample } from "./audio.ts";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  date?: string;
}

// Web search lives in search.ts; re-exported so existing imports keep working.
export { needsWebSearch, cleanSearchQuery, webSearch, formatSearchContext } from "./search.ts";

function decodeHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function unwrapDdgUrl(rawHref: string): string {
  try {
    const normalized = rawHref.startsWith("//") ? "https:" + rawHref : rawHref;
    const u = new URL(normalized, "https://duckduckgo.com");
    const uddg = u.searchParams.get("uddg");
    const finalUrl = uddg ? decodeURIComponent(uddg) : u.href;
    return /^https?:\/\//i.test(finalUrl) ? finalUrl : "";
  } catch {
    return "";
  }
}

export function parseDdgHtml(html: string, limit = 4): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split(/class="result__body"/i).slice(1);
  for (const block of blocks) {
    if (results.length >= limit) break;
    if (/result--ad/i.test(block.slice(0, 200))) continue;
    const linkMatch = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = unwrapDdgUrl(linkMatch[1].replace(/&amp;/g, "&"));
    const title = decodeHtml(linkMatch[2]);
    const snippetMatch = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
    const snippet = snippetMatch ? decodeHtml(snippetMatch[1]) : "";
    if (title && url) results.push({ title, url, snippet });
  }
  return results;
}


export async function fetchImageAsBase64(url: string, maxBytes = 10_000_000): Promise<{ base64: string; buffer: Buffer } | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const len = Number(r.headers.get("content-length") || "0");
    if (len > maxBytes) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > maxBytes) return null;
    return { base64: buf.toString("base64"), buffer: buf };
  } catch {
    return null;
  }
}

export function isImageAttachment(contentType?: string | null, name?: string | null): boolean {
  if (contentType?.toLowerCase().startsWith("image/")) return true;
  return /\.(?:png|jpe?g|webp|gif)$/i.test(name || "");
}

export function isAudioAttachment(contentType?: string | null, name?: string | null): boolean {
  const ct = (contentType || "").toLowerCase();
  if (ct.startsWith("audio/") || ct === "application/ogg") return true;
  return /\.(?:ogg|oga|opus|webm|wav)$/i.test(name || "");
}

export function wantsVoiceNoteReply(text: string, incomingWasVoiceNote: boolean): boolean {
  if (incomingWasVoiceNote) return true;
  return /\b(?:send\s+(?:a\s+)?voice\s*(?:note|message|msg|clip|reply)|reply\s+(?:with\s+|in\s+)?(?:voice|audio)|say\s+(?:it\s+)?out\s+loud)\b/i.test(
    text
  );
}

export function pcm24kToWav(pcm24kMono: Buffer, sampleRate = 24000): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * 2;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm24kMono.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20);  // AudioFormat = 1 (PCM)
  header.writeUInt16LE(1, 22);  // NumChannels = 1 (mono)
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(2, 32);  // BlockAlign
  header.writeUInt16LE(16, 34); // BitsPerSample
  header.write("data", 36);
  header.writeUInt32LE(pcm24kMono.length, 40);
  return Buffer.concat([header, pcm24kMono]);
}

function decodeWavTo16kMono(wav: Buffer): Buffer | null {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  let offset = 12;
  let channels = 1, rate = 16000, bits = 16, format = 1;
  let dataSlice: Buffer | null = null;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "fmt " && size >= 16 && start + size <= wav.length) {
      format = wav.readUInt16LE(start);
      channels = wav.readUInt16LE(start + 2);
      rate = wav.readUInt32LE(start + 4);
      bits = wav.readUInt16LE(start + 14);
    } else if (id === "data") {
      dataSlice = wav.subarray(start, Math.min(wav.length, start + size));
      break;
    }
    offset = start + size + (size % 2);
  }
  if (!dataSlice || format !== 1 || bits !== 16 || channels < 1) return null;
  const frameBytes = channels * 2;
  const srcFrames = Math.floor(dataSlice.length / frameBytes);
  const dstFrames = Math.floor((srcFrames * 16000) / rate);
  if (dstFrames <= 0) return null;
  const out = Buffer.alloc(dstFrames * 2);
  for (let i = 0; i < dstFrames; i++) {
    const srcIdx = Math.min(srcFrames - 1, Math.floor((i * rate) / 16000));
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += dataSlice.readInt16LE(srcIdx * frameBytes + c * 2);
    out.writeInt16LE(Math.round(sum / channels), i * 2);
  }
  return out;
}

export async function decodeAudioUrlTo16kPcm(url: string, name?: string | null): Promise<Buffer | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 8_000_000) return null;
    if (/\.wav$/i.test(name || "") || buf.toString("ascii", 0, 4) === "RIFF") {
      return decodeWavTo16kMono(buf);
    }
    // Discord voice notes are Ogg Opus streams (or WebM Opus clips).
    const isWebm = /\.webm$/i.test(name || "");
    return await new Promise<Buffer | null>(resolve => {
      const demuxer = isWebm ? new prism.opus.WebmDemuxer() : new prism.opus.OggDemuxer();
      const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
      const parts: Buffer[] = [];
      let total = 0, settled = false;
      const finish = (res: Buffer | null) => {
        if (settled) return;
        settled = true;
        demuxer.destroy();
        decoder.destroy();
        resolve(res);
      };
      const timer = setTimeout(() => finish(parts.length ? Buffer.concat(parts) : null), 10000);
      demuxer.on("error", () => { clearTimeout(timer); finish(null); });
      decoder.on("error", () => { clearTimeout(timer); finish(null); });
      decoder.on("data", (chunk: Buffer) => {
        const pcm16k = downsample(chunk);
        parts.push(pcm16k);
        total += pcm16k.length;
        if (total >= 1_024_000) { // Cap at 32s
          clearTimeout(timer);
          finish(Buffer.concat(parts));
        }
      });
      decoder.once("end", () => {
        clearTimeout(timer);
        finish(parts.length ? Buffer.concat(parts) : null);
      });
      Readable.from([buf]).pipe(demuxer).pipe(decoder);
    });
  } catch {
    return null;
  }
}
