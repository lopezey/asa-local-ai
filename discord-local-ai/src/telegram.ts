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
  private readonly links: Map<number, string>;
  private readonly onMessage: (m: TelegramIncoming) => Promise<TelegramReply>;

  constructor(token: string, links: Map<number, string>, onMessage: (m: TelegramIncoming) => Promise<TelegramReply>) {
    this.api = `https://api.telegram.org/bot${token}`;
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
        const updates = await this.call<{ update_id: number; message?: { chat: { id: number; type: string }; from?: { id: number }; text?: string; caption?: string } }[]>(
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

  private async handle(msg: { chat: { id: number; type: string }; from?: { id: number }; text?: string; caption?: string }): Promise<void> {
    const from = msg.from?.id;
    const text = (msg.text || msg.caption || "").trim();
    if (!from || msg.chat.type !== "private" || !text) return;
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
      const reply = await this.onMessage({ chatId: msg.chat.id, telegramUserId: from, discordUserId, text });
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
