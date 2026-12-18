# Asa — Local Multimodal Discord Voice & Chat AI

**Asa** is a 100% local, privacy-first Discord AI companion featuring real-time voice calls, `@mention` & DM chat, vision, live web search, local SDXL image/meme generation, voice cloning, and adaptive server style learning—packaged with a native Windows system-tray launcher (`Asa.exe`) and an optional full-duplex **AmphionLive-1.0** WebSocket bridge.

---

## Highlights

- **Real-Time Voice Calls (`/join`):** Low-latency local pipeline (`Discord Opus → faster-whisper STT → Ollama LLM → Kokoro / LuxTTS voice synthesis → 48 kHz Discord audio`) with automatic barge-in interruption and speaker tracking.
- **Full-Duplex Bridge Mode (`VOICE_BACKEND=amphion`):** Optional 20 ms streaming WebSocket adapter for [AmphionLive-1.0](discord-local-ai/AMPHION.md) with 48-tap sinc resampling, sticky/loudest floor selection, and echo suppression.
- **Instagram-Style `@Asa` Chat & DMs:** Tag `@Asa` in any text channel, reply to threads, or DM directly with per-channel memory and natural burst-typing.
- **Image & Meme Generation (`/imagine` or `@Asa make a meme...`):** Supports local **ComfyUI (SDXL)** on GPU hosts, local **SD-Turbo** (`/imagine` on CPU/GPU), or zero-CPU **Pollinations** (`IMAGE_BACKEND=pollinations`), with Impact meme captions overlaid locally via Pillow.
- **Auto Hardware Scaling & Live `/model` Switching:** With `OLLAMA_MODEL=auto` and `WHISPER_MODEL=auto`, Asa detects your GPU VRAM / RAM at startup (`qwen3:8b`, `qwen3:4b-instruct`, or `qwen3:1.7b`), and `/model` lets you switch models live in Discord.
- **Multimodal Vision & Voice Notes:** Understands attached screenshots/images via `gemma3:4b` and transcribes/replies to Discord `.ogg` voice notes in Asa's voice.
- **Live Web Search + Wiki Reader:** Queries Bing RSS, Google News RSS, Steam News, and Wikipedia—and extracts readable text from wiki/guide pages for up-to-date answers.
- **Adaptive Style & Memory Learning:** Learns server phrasing cadence, vocabulary, and emoji frequency (`data/store.json`), with an interactive web trainer (`Train Asa.cmd`) and bulk Discord export support (`npm run train-style`).
- **Native Windows Tray Launcher:** C# / .NET 8 WinForms tray app ([`launcher/`](discord-local-ai/launcher)) using a Windows Job Object so Task Manager groups all child processes under **Asa** and exits cleanly together.

---

## Architecture

```text
discord-local-ai/
├── src/
│   ├── index.ts        # Discord bot, slash commands, voice call & @mention chat orchestrator
│   ├── local.ts        # Ollama streaming chat, vision routing, local speech HTTP client
│   ├── speech/         # (see speech/server.py) Whisper STT + Kokoro / LuxTTS voice clone
│   ├── hardware.ts     # GPU VRAM & RAM tier detection for OLLAMA_MODEL=auto
│   ├── comfy.ts        # ComfyUI SDXL, SD-Turbo, Pollinations & meme caption pipeline
│   ├── search.ts       # Multi-source live web search + wiki page text extraction
│   ├── media.ts        # Voice note Ogg/WAV decoding, attachment helpers, WAV encoding
│   ├── memory.ts       # Persistent facts & adaptive server style profile
│   ├── corpus.ts       # TF-IDF phrasing retrieval + style model
│   ├── policy.ts       # Voice/chat prompts, turn-taking, barge-in & disambiguation rules
│   ├── trainer.ts      # Local web UI for style training & evaluation
│   └── amphion/        # Full-duplex 20 ms WebSocket bridge for AmphionLive-1.0
├── speech/server.py    # Local Python HTTP speech server (faster-whisper + kokoro-onnx + luxtts)
├── launcher/           # .NET 8 Windows tray app (Asa.csproj, Program.cs, asa.ico)
├── tools/              # Style training, history backfill, meme captioning & voice ref scripts
└── tests/              # 72 automated unit & integration tests
```

---

## Quick Start (Windows)

1. **Prerequisites:** Node.js 24 LTS, Python 3.11 (64-bit), [Ollama](https://ollama.com/download/windows), and optionally `.NET 8 SDK` (to build `Asa.exe`) and [ComfyUI](https://github.com/comfyanonymous/ComfyUI) (for `/imagine`).
2. **Install & configure:**
   ```powershell
   cd discord-local-ai
   .\setup-windows.cmd
   ```
   Copy `.env.example` to `.env` (created automatically by setup) and add your `DISCORD_TOKEN` and `DISCORD_GUILD_ID`.
3. **Run:**
   - Double-click **`Start Asa.cmd`**, **or** build the single-app tray launcher:
     ```powershell
     dotnet publish discord-local-ai\launcher\Asa.csproj -c Release -r win-x64 -o .
     ```
     and run **`Asa.exe`**.

See [discord-local-ai/README.md](discord-local-ai/README.md) for full configuration options and [discord-local-ai/AMPHION.md](discord-local-ai/AMPHION.md) for full-duplex AmphionLive setup.

## Quick Start (Unraid / Docker)

- **Native Unraid Docker GUI:** See [UNRAID.md](UNRAID.md) for the 1-line template install (`unraid/my-asa-local-ai.xml`) using `ghcr.io/lopezey/asa-local-ai:cpu` (slim CPU-only image) or `:latest` (with GPU libraries) and automatic hardware-tier model selection (`OLLAMA_MODEL=auto`, `WHISPER_MODEL=auto`).
- **Docker Compose:**
  ```bash
  cp discord-local-ai/.env.example discord-local-ai/.env   # set DISCORD_TOKEN & DISCORD_GUILD_ID
  docker compose up -d --build
  ```

---

## Verification

```powershell
cd discord-local-ai
npm run check   # TypeScript typecheck
npm test        # 72 unit & integration tests
```
