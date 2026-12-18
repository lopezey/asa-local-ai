# Nova — local Discord AI voice bot

For full-duplex audio with an existing AmphionLive-1.0 server, follow the [AmphionLive setup and testing guide](AMPHION.md). The default local backend below stays active until you select `VOICE_BACKEND=amphion`. In bridge mode, eligible speech goes to the configured model server, whose recording settings apply.

**On this PC** double-click `Start Nova.cmd` in the parent folder after setup. It uses the project-local Node 24 runtime, starts Ollama and speech if needed, then connects the bot to Discord. Leave that window open. Press Ctrl+C to stop. The older `start-bot.cmd` forwards to the same launcher when available.

If the window shows an invitation link, open it and authorize the bot on the server matching `DISCORD_GUILD_ID`. The bot registers commands when Discord confirms it joined. Run `/join` and speak the name in `BOT_NAME`.

A private, English-first Discord bot with conversational voice. It uses free local models, not ChatGPT, ElevenLabs, a subscription, or cloud inference. Discord still carries voice traffic; initial setup downloads dependencies and model weights. You need your own PC running while the bot is in a call. Electricity, internet and storage are not free.

## Quick Windows setup (your Ryzen 7 5800XT / RX 7900 GRE / 32 GB RAM)

1. Extract the ZIP to a normal folder (not inside the ZIP preview).
2. Install:
   - Node.js **24 LTS** — https://nodejs.org/en/download
   - Python **3.11 x64** — https://www.python.org/downloads/ (include the Windows Python launcher).
   - Ollama for Windows — https://ollama.com/download/windows (open Ollama so its local service starts).
   - Keep AMD drivers updated. Ollama can use ROCm or Vulkan depending on your installed drivers; check with `ollama ps`. Speech recognition and synthesis use the CPU.
3. Double-click `setup-windows.cmd`. This installs Node/Python dependencies, downloads Qwen3 (roughly 2.5 GB), and creates .env. The first speech-server run downloads additional models. Leave several GB free. No API key purchases.
4. Create the Discord bot below and fill in your .env file (Notepad is fine).
5. Double-click `start-speech.cmd`. Wait until the window says “Speech server ready”. First time can take several minutes.
6. Double-click `start-bot.cmd`. When the bot says Ready, go to a regular voice channel on your Discord server and run `/join`.
7. Listening starts immediately. Say “Hey Nova, what do you think?” using your configured bot name or try `/ask message:Tell us a joke`. Leave both terminal windows open.

## Create a Discord bot (free, only once)

- Open https://discord.com/developers/applications and select **New Application**. Give it a name (e.g. Nova).
- Under **Bot**, create/locate the bot user, use **Reset Token** if necessary and copy its token straight into your local `.env` as `DISCORD_TOKEN=...`. Never share this token, upload .env, or commit it to Git.
- Under **Installation** or **OAuth2 / URL Generator**, configure **Guild Install**, with scopes `bot` and `applications.commands`. Grant View Channels, Connect, and Speak; Send Messages and Use Application Commands are also useful. Do not grant Administrator.
- Open the generated install link and select a server where you have Manage Server permissions.
- In Discord settings → Advanced, enable Developer Mode. Right-click your server icon → Copy Server ID; paste into `.env` as `DISCORD_GUILD_ID=...`.
- The bot needs no privileged message-content or member intents. For simplicity it registers its commands only in that one server, replacing that application's existing guild commands.

## Commands

| Command | What it does |
|---|---|
| /join | Joins your regular voice channel, starts listening and speaks a short greeting. |
| /mode style:Social | Answers directly one-on-one. In a group, responds to its name and occasionally interjects (30% chance after a 14-second cooldown). |
| /mode style:Active | Reply to most completed turns when no one else is speaking. |
| /mode style:Name | Respond only to spoken bot-name mentions or /ask. |
| /voice preset:Asa | Pick the custom Asa blend or one of five original voices. Heart restores the original sound. |
| /ask message:... | Explicitly request a spoken response. |
| /imagine prompt:... [image:...] | Generate a new image or restyle an attached image locally via ComfyUI (`SDXL`). |
| /memory action:... [text:...] | View, add, forget, or clear persistent facts Asa remembers across sessions. |
| /style action:... [text:...] | Inspect, scan channel history, feed samples, or toggle how Asa mirrors your Discord lingo & cadence. |
| /status | Show voice status, mode, voice, clip counts and time to last reply at the host. After disconnection, show the last reason since startup. |
| /leave | Disconnect and discard in-memory history. |

### `@Asa` chat, DMs, vision, voice notes & style training
- **Tag `@Asa` anywhere or DM directly:** Mention `@Asa` in any server text channel, reply to her messages, or DM her directly.
- **Imagine & Reimagine in chat:** Write `@Asa imagine ...` / `@Asa draw ...` to render via local ComfyUI, or reply to any image with `@Asa make this anime` / `@Asa put him on Mars` to restyle it.
- **Vision & screenshots:** Attach or reply to any image/screenshot and ask `@Asa what's in this?` or `read this` (uses `VISION_MODEL=gemma3:4b`).
- **Voice notes & live web search:** Send a Discord voice message to `@Asa` (or ask her to *"send a voice note"*) to get transcribed + playable `"Ah-sa"` voice replies in chat. Questions about current events, patch notes, scores, or prices trigger automatic live web search.
- **Teach Asa your preferences.** Double-click `Train Asa.cmd` beside `Start Asa.cmd`. Keep the console open. The first round may take a minute while Ollama starts. The trainer runs entirely on this PC and never connects to Discord. Each round shows one question, invitation or request from chat. Practice as though the friend sent it to you. The archive lacks recipient information, so the trainer infers direct address from the wording. Use **Try your own incoming message** to test a specific prompt without adding it to the archive.
- The local model writes up to six options per set. **Chat draft** uses normal first-pass text settings without private memory, live context or final reranking. Other options use varied generation instructions and sampling. Click a reply or press **1–6** to highlight it. **More replies** generates another set for the same message without recording a vote. Use the arrows to revisit earlier sets. Highlights and your typed answer carry across sets. Select more than one if you like, leaving at least one for comparison. Optionally write a preferred response. **Save & next** learns from all favorites versus the remaining drafts across all sets. **Skip message** records nothing. **Undo last save** reverses the latest round, including a save from a previous session. Ctrl+C closes the trainer. It also exits after an hour idle.
- **How learning works.** A local word-pair model learns from saved human messages within `CORPUS_MAX_AGE_DAYS` (default 365) and rebuilds on new messages, edits, deletions and opt-outs. Practice choices train a separate pairwise ranking model. `data/preferences.json` contains numeric features and timestamps. It is local and should be kept private. Saved preferences persist separately from the archive and the speech summary. No Qwen weights change.
- With style enabled, the bot checks for preference changes on the next text turn. It compares drafts for casual responses, which can add generation time. Voice calls do not use the preference ranker. Use `/style action:Status` to see counts and `/style action:Disable` to pause style mirroring. Reset clears the older summary only. Practice uses the bot's saved guild archive, excluding DMs and opted-out users. To add older chats, enable Message Content Intent and use the moderator history scan. The separate `npm run train-style` export tool writes a Modelfile and dataset for offline use.

The bot processes speech from everyone in the channel, including people who join later. A successful `/join` plays a spoken greeting and clears the private progress indicator. Only the requester sees command errors. Anyone in the call can run `/leave` to disconnect and clear the conversation history. The bot automatically leaves when the last human leaves or the session limit is reached (default 3 hours).

## Local model choices and tuning

Edit .env before launching the bot:
- `BOT_NAME=Asa` keeps the Discord spelling and pronounces it “Ah-sa.” The recognizer also accepts Asah and Aasah.
- `MODE=social`: active or name are alternatives.
- `VOICE=asa` blends Bella, Sky and Nicole. Other options include af_heart, af_bella, af_sarah, am_adam and am_michael.
- `OLLAMA_PORT=11435` uses Asa's dedicated local instance. The main Windows launcher starts it and warms the model. The default port without this setting is 11434. In PowerShell, use `$env:OLLAMA_HOST="127.0.0.1:11435"` before `ollama ps` to check the dedicated instance.
- `VOICE_SPEED=1.05`: 0.8–1.3.
- `PERSONALITY="Laid-back, sarcastic gaming friend with short playful replies."`
- `OLLAMA_MODEL=qwen3:4b-instruct`: lighter and faster than larger models. If desired, run `ollama pull qwen3:8b` and change this value; GPU memory/latency may be higher, especially while gaming.
- `WHISPER_MODEL=base.en`: English recognition. Try tiny.en for speed, small.en for accuracy.
- `MAX_SESSION_MINUTES=180`: automatic disconnect.
- `SPEECH_PORT=8765`: local server port, change both together by editing .env and restarting.

## Architecture

Discord voice receiver → per-user Opus decoder → PCM 16 kHz mono → local faster-whisper → named, short-lived conversation history → local Ollama Qwen3 → sentence chunks → local Kokoro 24 kHz PCM → 48 kHz stereo → Discord audio player.

The bot waits for 300 ms of silence, transcribes, then allows 25 ms for nearby turns. It prepares the next phrase while the previous one plays. Sustained voice energy interrupts playback and cancels generation. Background noise can also trigger interruptions. Speaker labels come from separate Discord streams. The bot keeps conversation history in memory and writes no recordings or transcripts. Both local AI endpoints use loopback addresses. Ollama and Discord have their own independent behavior and logging.

## Manual install / Linux

Use Node.js 24, Python 3.11 (or compatible Python 3.10–3.13 where available), and Ollama, then:

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r speech/requirements.txt
ollama pull qwen3:4b-instruct
cp .env.example .env
# Fill in .env
.venv/bin/python speech/server.py
# In another terminal:
npm start
```

## Troubleshooting

- **No slash commands:** Check bot invitation scopes, guild ID, and terminal errors; restart bot.
- **Speech server not ready:** Wait for model downloads, confirm internet during setup and Python 3.11. If phonemizer complains about eSpeak, install eSpeak NG from https://github.com/espeak-ng/espeak-ng/releases and retry.
- **Ollama unavailable:** Launch Ollama or run `ollama serve` (if not already running), then `ollama pull qwen3:4b-instruct`.
- **No audio:** Check Connect/Speak permissions and server muting, and use a regular voice channel. Inspect dependency report: `node --input-type=module -e "import {generateDependencyReport} from '@discordjs/voice'; console.log(generateDependencyReport())"`.
- **Too slow while gaming:** Use /mode Name; try tiny.en and a smaller Ollama model. Monitor Task Manager and `ollama ps`. No guaranteed latency: local GPU load, CPU load, talking length and Discord networking all affect response time.
- **Bot disconnects:** Use `/status` to check the reason. The bot allows 30 seconds for a dropped connection to recover. It ends a call on removal, a forced move, an empty channel or the session time limit. Use `/join` for a new call.
- **Overlapping talk:** Separate per-user decoding allows speaker identification, but transcription is serialized for CPU efficiency. Long continuous utterances are capped at 16 sec and very busy calls may drop older work instead of building an unbounded backlog.
- **Not exactly Dessa:** This is a turn-based local STT/LLM/TTS pipeline. Kokoro is expressive but cannot reproduce Dessa's full-duplex spontaneous laughter or the exact voice. It does not retain memory across calls.

## Implementation checks

`npm test` verifies resampling, conversation response policies and speech cleanup. `npm run check` verifies TypeScript types. The Python module can be checked with `python -m py_compile speech/server.py`. A real Discord call requires your token, voice channel, and installed local model weights; live latency and compatibility must be verified on your PC.

## Dependencies and documentation

- Discord.js voice: https://discord.js.org/docs/packages/voice/0.19.2
- Ollama: https://docs.ollama.com/
- Qwen3: https://ollama.com/library/qwen3
- faster-whisper: https://github.com/SYSTRAN/faster-whisper
- Kokoro ONNX: https://github.com/thewh1teagle/kokoro-onnx

Model weights are downloaded separately; their upstream licenses apply.
