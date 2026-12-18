# Running Asa on Unraid (or any Linux Docker host)

Asa automatically detects your hardware when `OLLAMA_MODEL=auto` and `WHISPER_MODEL=auto` are set:

| Hardware Tier | Detected Specs | Auto LLM | Auto Whisper |
|---|---|---|---|
| **High GPU** | ≥ 12 GB VRAM (e.g. RX 7900 GRE / RTX 4080) | `qwen3:8b` | `base.en` |
| **Mid GPU** | 6–11 GB VRAM (e.g. RTX 3060 / 4060) | `qwen3:4b-instruct` | `base.en` |
| **CPU-only (≥16 GB RAM)** | e.g. Unraid Ryzen 5 3600 + 32 GB RAM | `qwen3:4b-instruct` | `tiny.en` |
| **CPU-only (<16 GB RAM)** | Low-RAM mini-PC / VPS | `qwen3:1.7b` | `tiny.en` |

You can also switch models live in Discord anytime with `/model name:<model>` (or `/model` to list installed models).

---

## Option A — Unraid Compose Manager (Recommended)

1. Install **Compose Manager** from Unraid Community Applications.
2. Clone the repo onto your Unraid array/cache (for example `/mnt/user/appdata/asa-local-ai`):
   ```bash
   cd /mnt/user/appdata
   git clone https://github.com/lopezey/asa-local-ai.git
   cd asa-local-ai
   ```
3. Create your `.env` from the example and fill in `DISCORD_TOKEN` and `DISCORD_GUILD_ID`:
   ```bash
   cp discord-local-ai/.env.example discord-local-ai/.env
   nano discord-local-ai/.env
   ```
   For CPU-only Unraid, the included `docker-compose.yml` already sets:
   - `OLLAMA_MODEL=auto` (`qwen3:4b-instruct` on 32 GB RAM)
   - `WHISPER_MODEL=auto` (`tiny.en` on CPU)
   - `VOICE=asa` (fast Kokoro voice)
   - `COMFYUI_ENABLED=false` (unless you point `COMFYUI_URL` to a GPU PC)
4. Start the stack:
   ```bash
   docker compose up -d --build
   ```
   First boot builds the image, downloads `qwen3:4b-instruct` (~2.5 GB), `tiny.en`, and Kokoro voices automatically. Watch progress with:
   ```bash
   docker compose logs -f asa
   ```

*(Optional)* If you add an NVIDIA/AMD GPU to Unraid later, pass it through to the `ollama` service in `docker-compose.yml` and Asa will automatically scale up to `qwen3:8b` + `base.en` when `OLLAMA_MODEL=auto`.
