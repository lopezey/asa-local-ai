/**
 * Reads the full history of every text channel Asa can see into data/corpus.json,
 * the same as `/style action:History all`, but from the command line.
 * Stop the bot first: it keeps the corpus in memory and would overwrite this run.
 *
 * Usage: npm run backfill-history            (new messages only)
 *        npm run backfill-history -- --refresh (re-read everything, e.g. to pick up reactions)
 */
import { Client, GatewayIntentBits, ChannelType, Events } from "discord.js";
import { createServer } from "node:net";
import { createHash } from "node:crypto";
import { corpus, backfillChannel, type FetchableChannel } from "../src/corpus.ts";

const token = process.env.DISCORD_TOKEN, guildId = process.env.DISCORD_GUILD_ID;
const botName = process.env.BOT_NAME || "Asa";
if (!token || !guildId) {
  console.error("Set DISCORD_TOKEN and DISCORD_GUILD_ID in .env first.");
  process.exit(1);
}

// The bot holds this pipe while it runs (see src/index.ts).
if (process.platform === "win32") {
  const lock = createServer(s => s.destroy());
  const id = createHash("sha256").update(token).digest("hex").slice(0, 24);
  await new Promise<void>(resolve => {
    lock.on("error", (err: NodeJS.ErrnoException) => {
      console.error(err.code === "EADDRINUSE" ? "The bot is running. Close it first, then run this again." : "Could not check whether the bot is running.");
      process.exit(1);
    });
    lock.listen("\\\\.\\pipe\\discord-local-ai-" + id, resolve);
  });
  lock.unref();
}

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
const ready = new Promise<void>(resolve => client.once(Events.ClientReady, () => resolve()));
await client.login(token);
await ready;

try {
  const guild = await client.guilds.fetch(guildId);
  const me = await guild.members.fetchMe();
  const channels = [...(await guild.channels.fetch()).values()].filter(
    ch => ch && ch.type === ChannelType.GuildText && ch.permissionsFor(me)?.has(["ViewChannel", "ReadMessageHistory"])
  );
  // --refresh re-reads everything from the start, filling in reactions on messages already saved.
  if (process.argv.includes("--refresh")) for (const ch of channels) if (ch) corpus.setProgress(ch.id, { complete: false });
  console.log(`Scanning ${channels.length} channel(s) in ${guild.name}. Saved so far: ${corpus.size} messages.`);
  let total = 0, added = 0;
  for (const ch of channels) {
    if (!ch) continue;
    let lastLog = 0;
    const r = await backfillChannel(ch as unknown as FetchableChannel, corpus, {
      botName,
      botId: client.user!.id,
      onProgress: read => {
        if (read - lastLog >= 2000) {
          lastLog = read;
          console.log(`  #${ch.name}: ${read} read...`);
        }
      }
    });
    total += r.read;
    added += r.added;
    console.log(`#${ch.name}: read ${r.read}, saved ${r.added}${r.complete ? "" : " (not finished, run again to continue)"}`);
  }
  console.log(`Done. Read ${total} messages, saved ${added} new lines. Total saved: ${corpus.size}.`);
} finally {
  corpus.flush();
  await client.destroy();
}
process.exit(0);
