<div align="center">
  <img src="assets/asa-plushie.png" alt="Asa Plushie Logo" width="160" />

  <h1>AsaBot</h1>
  <p><strong>A local, multimodal Discord AI: real-time voice calls, @mention &amp; DM chat, vision, live web search, image and meme generation, voice cloning, and group-style learning. Runs on Windows or Unraid.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-24_LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 24" />
    <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Python-3.11-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11" />
    <img src="https://img.shields.io/badge/.NET-8_Tray_App-512BD4?style=flat-square&logo=dotnet&logoColor=white" alt=".NET 8" />
    <img src="https://img.shields.io/badge/Docker-GHCR_CPU_%26_GPU-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker" />
    <img src="https://img.shields.io/badge/Tests-101_Passing-2ea44f?style=flat-square" alt="101 Tests Passing" />
  </p>

  <p>
    <a href="#features">Features</a> •
    <a href="#architecture">Architecture</a> •
    <a href="#commands">Commands</a> •
    <a href="#auto-hardware-scaling">Hardware Scaling</a> •
    <a href="#quick-start">Quick Start</a> •
    <a href="UNRAID.md">Unraid Guide</a>
  </p>
</div>

---

## Features

| Capability | How It Works |
|---|---|
| **Real-Time Voice Calls** | `Discord Opus → faster-whisper STT → Ollama LLM → Kokoro / LuxTTS → 48 kHz Discord` with barge-in interruption and per-speaker tracking. |
| **Full-Duplex Bridge** | Optional `VOICE_BACKEND=amphion` 20 ms streaming WebSocket adapter for [AmphionLive-1.0](discord-local-ai/AMPHION.md) with 48-tap sinc resampling and echo suppression. |
| **@Asa Chat & DMs** | Tag `@Asa` in any text channel, reply to threads, or DM directly with per-channel memory, typing indicators, and natural multi-message bursts. |
| **Vision & Voice Notes** | Understands attached screenshots/images via `gemma3:4b` and transcribes/replies to Discord `.ogg` voice messages in Asa's voice. |
| **Image & Meme Gen** | Supports local **ComfyUI (SDXL)** on GPU, local **SD-Turbo** (`/imagine` endpoint), or zero-CPU **Pollinations**, with Impact meme captions overlaid locally via Pillow. |
| **Live Web + Wiki Search** | Queries Bing RSS, Google News RSS, Steam News, and Wikipedia—and extracts readable text from wiki pages so answers stay current across any franchise. |
| **Group Style Learning** | Auto-scans channel history into a TF-IDF phrasing corpus (`corpus.jsonl`) and style profile (`store.json`) to mirror your server's cadence, slang, and emoji rate. |
| **Asa Wrapped** | `/wrapped` recaps any month or year from the saved chat: top yappers, signature words, top reactions, the most-reacted message (pictures included, reposted with the recap) and roast awards. Posts itself on the 1st of each month (and a yearly one on January 1st) when `WRAPPED_CHANNEL_ID` is set. |
| **Who Said It?** | `/whosaid` quotes a real line from a public channel; people guess the author with buttons. 2 points for the first right guess, 1 after, with a saved leaderboard. |
| **Server Butler** | On Unraid she watches disks (temperature, space, errors), parity checks and Docker containers, and DMs you (only you) when something changes. Ask her "is plex down?" or "what's eating my ram?", or run `/server`. Read-only. |
| **Friend Profiles** | She slowly gets to know each person from what they say in public channels (never DMs): what they're into, their role in the group, running jokes, how they like to be treated, what's going on with them. She uses it to make replies and roasts specific and, now and then, to ask how something went. Health, sexuality, religion, money, family, names, schools, locations and drugs are never kept. `/profile` shows each person their notes, deletes any, or opts out. |
| **Reaction Join-In** | When people react to a message, she may join in: the same emoji, a different one that fits, or nothing if it doesn't land. Never on her own messages. |
| **Telegram** | Text her from your phone, including voice notes and pictures, with the same memory and personality; the conversation is shared with your Discord DMs. Only linked accounts get answers. |
| **Native Windows Tray App** | C# / .NET 8 launcher ([`launcher/`](discord-local-ai/launcher)) using a Windows Job Object so Task Manager groups all child processes under **Asa** and exits cleanly together. |

---

## Architecture

```mermaid
flowchart LR
    D["Discord Voice & Chat"] --> B["Node.js Bot (src/index.ts)"]
    B -->|Opus / PCM| S["Python Speech Server (Whisper + Kokoro / LuxTTS)"]
    B -->|Chat / Vision| O["Ollama (qwen3 + gemma3:4b)"]
    B -->|Search / Wiki| W["Live Search (Bing, GNews, Steam, Wiki)"]
    B -->|Images / Memes| I["ComfyUI SDXL / SD-Turbo / Pollinations + Pillow"]
    B -->|Style & Facts| M["Adaptive Corpus & Memory (data/)"]
```

<details>
<summary><strong>Project layout</strong></summary>

```text
├── assets/                   # Logo & README assets
├── unraid/                   # Native Unraid DockerMan template (my-asa-local-ai.xml)
├── discord-local-ai/
│   ├── src/
│   │   ├── index.ts          # Discord client, slash commands, voice call & @mention orchestrator
│   │   ├── start.ts          # Cross-platform launcher (Ollama, speech server, auto hardware tier)
│   │   ├── hardware.ts       # GPU VRAM & RAM tier detection for OLLAMA_MODEL=auto
│   │   ├── local.ts          # Ollama streaming chat, vision routing, dynamic /model switching
│   │   ├── comfy.ts          # ComfyUI SDXL, SD-Turbo, Pollinations & meme caption pipeline
│   │   ├── search.ts         # Multi-source live web search + wiki page text extraction
│   │   ├── media.ts          # Voice note Ogg/WAV decoding & attachment helpers
│   │   ├── memory.ts         # Persistent facts, emoji rate & server style profile
│   │   ├── corpus.ts         # TF-IDF phrasing retrieval + style model
│   │   ├── policy.ts         # Prompts, turn-taking, barge-in & disambiguation rules
│   │   ├── wrapped.ts        # Asa Wrapped monthly/yearly recaps
│   │   ├── whosaid.ts        # "Who said it?" game and leaderboard
│   │   ├── butler.ts         # Unraid disk, parity & Docker watcher
│   │   ├── telegram.ts       # Telegram long-polling bridge
│   │   ├── profiles.ts       # Per-person notes built from public chat
│   │   ├── reactlog.ts       # Reaction log for recaps
│   │   ├── trainer.ts        # Local web UI for style training & evaluation
│   │   └── amphion/          # Full-duplex 20 ms WebSocket bridge for AmphionLive-1.0
│   ├── speech/server.py      # Local Python HTTP server (faster-whisper + kokoro-onnx + luxtts)
│   ├── launcher/             # .NET 8 Windows tray app (Asa.csproj, Program.cs, asa.ico)
│   ├── tools/                # Style training, backfill, meme captioning & voice ref scripts
│   ├── Dockerfile            # Single-container Linux image (:cpu & :latest)
│   └── tests/                # 101 automated unit & integration tests
├── docker-compose.yml        # Multi-service Docker Compose setup
├── Start Asa.cmd             # Windows direct launcher
├── Train Asa.cmd             # Launch local style trainer UI
└── UNRAID.md                 # Unraid Docker GUI setup guide
```

</details>

---

## Commands

| Command | Description |
|---|---|
| `/join` | Join your voice channel and start listening & speaking |
| `/leave` | Disconnect from voice and clear call memory |
| `/ask` | Ask Asa to speak an answer in the voice channel |
| `/imagine` | Generate an image or restyle an attached photo |
| `/model` | View installed Ollama models or switch models live without restarting |
| `/voice` | Switch TTS voice (`asa`, `mina`, `af_heart`, `af_bella`, `af_sarah`, `am_adam`, `am_michael`) |
| `/mode` | Set voice talkativeness (`active`, `social`, `name`) |
| `/memory` | View, add, forget, or clear persistent cross-session memories |
| `/style` | Inspect, scan channel history, feed samples, or toggle style mirroring |
| `/status` | Show voice connection state, active voice/mode, and reply latency |
| `/wrapped` | Asa Wrapped for last month, this month, this year, or any past year |
| `/whosaid` | Play a round of Who Said It?, or show the leaderboard |
| `/server` | Home server status: disks, parity, containers and RAM (owner only) |
| `/help` | How to talk to Asa and what each command does (only you see it) |
| `/profile` | See what Asa has picked up about you, delete a note, clear it all, or opt out (only you see it) |

---

## Auto Hardware Scaling

Set `OLLAMA_MODEL=auto` and `WHISPER_MODEL=auto` to let Asa pick the right models for whatever machine she runs on:

| Tier | Detected Hardware | LLM | Whisper STT |
|---|---|---|---|
| **High GPU** | ≥ 12 GB VRAM *(e.g. RX 7900 GRE / RTX 4080)* | `qwen3:8b` | `base.en` |
| **Mid GPU** | 6–11 GB VRAM *(e.g. RTX 3060 / 4060)* | `qwen3:4b-instruct` | `base.en` |
| **CPU (≥16 GB RAM)** | CPU-only server *(e.g. Unraid Ryzen 5 3600)* | `qwen3:4b-instruct` | `tiny.en` |
| **CPU (<16 GB RAM)** | Low-RAM mini-PC / VPS | `qwen3:1.7b` | `tiny.en` |

---

## Quick Start

<details open>
<summary><strong>Option 1 — Unraid (Native Docker GUI, 1-line template install)</strong></summary>

1. In the Unraid terminal, install the template:
   ```bash
   mkdir -p /boot/config/plugins/dockerMan/templates-user
   curl -fsSL https://raw.githubusercontent.com/lopezey/asabot/main/unraid/my-asa-local-ai.xml -o /boot/config/plugins/dockerMan/templates-user/my-asa-local-ai.xml
   ```
2. In Unraid **Docker → Add Container**, pick **`AsaBot`**, paste your `DISCORD_TOKEN` and `DISCORD_GUILD_ID`, and click **Apply**.
   - Uses `ghcr.io/lopezey/asa-local-ai:cpu` (~2 GB smaller for CPU-only Unraid) or `:latest` for GPU passthrough.
   - Full walkthrough in [UNRAID.md](UNRAID.md).

</details>

<details>
<summary><strong>Option 2 — Windows (Desktop &amp; Gaming PC)</strong></summary>

1. Install **Node.js 24 LTS**, **Python 3.11 (64-bit)**, **Ollama**, and optionally **.NET 8 SDK** & **ComfyUI**.
2. Run setup and add your `DISCORD_TOKEN` + `DISCORD_GUILD_ID` to `discord-local-ai/.env`:
   ```powershell
   cd discord-local-ai
   .\setup-windows.cmd
   ```
3. Double-click **`Start Asa.cmd`**, or build the single-app Windows tray launcher:
   ```powershell
   dotnet publish discord-local-ai\launcher\Asa.csproj -c Release -r win-x64 -o .
   ```
   and run **`Asa.exe`**. See [discord-local-ai/README.md](discord-local-ai/README.md) for all `.env` options.

</details>

<details>
<summary><strong>Option 3 — Docker Compose</strong></summary>

```bash
cp discord-local-ai/.env.example discord-local-ai/.env   # set DISCORD_TOKEN & DISCORD_GUILD_ID
docker compose up -d --build
```

</details>

---

## Verification

```powershell
cd discord-local-ai
npm run check   # TypeScript typecheck (tsc --noEmit)
npm test        # 72 unit & integration tests
```
