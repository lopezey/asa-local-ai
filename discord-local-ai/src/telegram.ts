/**
 * Telegram bridge: text Asa from your phone with the same brain, memory and personality.
 * Long-polls the Telegram Bot API (no webhook, no open port). Only Telegram accounts linked to a
 * Discord account in TELEGRAM_LINKS get answers; anyone else is told their id so the owner can add it.
 *
 *   TELEGRAM_BOT_TOKEN=123456:ABC...           from @BotFather
 *   TELEGRAM_LINKS=11111111:222222222222222222 telegram user id : discord user id, comma separated
 */
import { setTimeout as delay } from "node:timers/promises";

export interface TelegramIncoming {
  chatId: number;
  telegramUserId: number;
  discordUserId: string;
  text: string;
  /** Download links for an attached voice note (Ogg Opus) or picture. They contain the bot token: never log or show them. */
  voiceUrl?: string;
  photoUrl?: string;
}

interface TgMessage {
  chat: { id: number; type: string };
  from?: { id: number };
  text?: string;
  caption?: string;
  voice?: { file_id: string; file_size?: number };
  audio?: { file_id: string; mime_type?: string; file_size?: number };
  photo?: { file_id: string; width: number; height: number; file_size?: number }[];
  document?: { file_id: string; mime_type?: string; file_size?: number };
}

const MAX_FILE_BYTES = 10_000_000;

/** The attachment Asa can use: a voice note (or Ogg audio file) and/or a picture (largest size up to 10 MB). */
export function pickAttachments(m: TgMessage): { voiceId?: string; photoId?: string } {
  const fits = (f?: { file_size?: number }) => !!f && (f.file_size ?? 0) <= MAX_FILE_BYTES;
  const voice = fits(m.voice) ? m.voice : fits(m.audio) && /ogg|opus/i.test(m.audio!.mime_type || "") ? m.audio : undefined;
  const photo = [...(m.photo || [])].filter(fits).sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const doc = fits(m.document) && /^image\//i.test(m.document!.mime_type || "") ? m.document : undefined;
  return { voiceId: voice?.file_id, photoId: photo?.file_id || doc?.file_id };
}

export interface TelegramReply {
  text?: string;
  image?: Buffer;
}

/** "tg:discord,tg:discord" -> Map(tg -> discord). Bad pairs are skipped. */
export function parseLinks(raw: string | undefined): Map<number, string> {
  const links = new Map<number, string>();
  for (const pair of (raw || "").split(/[,\s]+/)) {
    const m = pair.match(/^(\d{3,15}):(\d{15,21})$/);
    if (m) links.set(Number(m[1]), m[2]);
  }
  return links;
}

export class TelegramBridge {
  private offset = 0;
  private stopped = false;
  private readonly api: string;
  private readonly files: string;
  private readonly links: Map<number, string>;
  private readonly onMessage: (m: TelegramIncoming) => Promise<TelegramReply>;

  constructor(token: string, links: Map<number, string>, onMessage: (m: TelegramIncoming) => Promise<TelegramReply>) {
    this.api = `https://api.telegram.org/bot${token}`;
    this.files = `https://api.telegram.org/file/bot${token}`;
    this.links = links;
    this.onMessage = onMessage;
  }

  private async call<T>(method: string, body: Record<string, unknown> | FormData, signal?: AbortSignal): Promise<T> {
    const r = await fetch(`${this.api}/${method}`, {
      method: "POST",
      ...(body instanceof FormData ? { body } : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: signal ?? AbortSignal.timeout(30000)
    });
    const data = (await r.json()) as { ok: boolean; result: T; description?: string };
    if (!data.ok) throw Error(`Telegram ${method}: ${data.description || r.status}`);
    return data.result;
  }

  stop(): void {
    this.stopped = true;
  }

  async start(): Promise<void> {
    const me = await this.call<{ username: string }>("getMe", {});
    console.log(`Telegram bridge on as @${me.username} (${this.links.size} linked account(s)).`);
    while (!this.stopped) {
      try {
        const updates = await this.call<{ update_id: number; message?: TgMessage }[]>(
          "getUpdates",
          { offset: this.offset, timeout: 50, allowed_updates: ["message"] },
          AbortSignal.timeout(65000)
        );
        for (const u of updates) {
          this.offset = u.update_id + 1;
          if (u.message) void this.handle(u.message);
        }
      } catch (err) {
        console.warn("Telegram polling error:", (err as Error).message);
        await delay(5000);
      }
    }
  }

  private async fileUrl(fileId: string): Promise<string | undefined> {
    const f = await this.call<{ file_path?: string }>("getFile", { file_id: fileId }).catch(() => null);
    return f?.file_path ? `${this.files}/${f.file_path}` : undefined;
  }

  private async handle(msg: TgMessage): Promise<void> {
    const from = msg.from?.id;
    const text = (msg.text || msg.caption || "").trim();
    const att = pickAttachments(msg);
    if (!from || msg.chat.type !== "private" || (!text && !att.voiceId && !att.photoId)) return;
    const discordUserId = this.links.get(from);
    if (!discordUserId) {
      await this.call("sendMessage", {
        chat_id: msg.chat.id,
        text: `i don't know you yet. your telegram id is ${from}: ask the owner to add it to TELEGRAM_LINKS`
      }).catch(() => {});
      return;
    }
    if (text === "/start") {
      await this.call("sendMessage", { chat_id: msg.chat.id, text: "yo it's me. same convo as discord dms, text away" }).catch(() => {});
      return;
    }
    const typing = setInterval(() => void this.call("sendChatAction", { chat_id: msg.chat.id, action: "typing" }).catch(() => {}), 4500);
    void this.call("sendChatAction", { chat_id: msg.chat.id, action: "typing" }).catch(() => {});
    try {
      const voiceUrl = att.voiceId ? await this.fileUrl(att.voiceId) : undefined;
      const photoUrl = att.photoId ? await this.fileUrl(att.photoId) : undefined;
      const reply = await this.onMessage({ chatId: msg.chat.id, telegramUserId: from, discordUserId, text, voiceUrl, photoUrl });
      if (reply.image) {
        const form = new FormData();
        form.set("chat_id", String(msg.chat.id));
        form.set("photo", new Blob([new Uint8Array(reply.image)], { type: "image/png" }), "asa.png");
        if (reply.text) form.set("caption", reply.text.slice(0, 1000));
        await this.call("sendPhoto", form, AbortSignal.timeout(60000));
      } else if (reply.text) {
        await this.call("sendMessage", { chat_id: msg.chat.id, text: reply.text.slice(0, 4000) });
      }
    } catch (err) {
      console.error("Telegram reply failed:", (err as Error).message);
      await this.call("sendMessage", { chat_id: msg.chat.id, text: "couldn't finish that rn, try again in a sec" }).catch(() => {});
    } finally {
      clearInterval(typing);
    }
  }
}
