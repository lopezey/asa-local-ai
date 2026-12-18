# Running Asa on Unraid (Native Docker GUI)

Asa runs as a **single Unraid container** with her crochet doll icon, Start/Stop/Logs controls, and all settings (`DISCORD_TOKEN`, `OLLAMA_MODEL`, `VOICE`, `MODE`, `PERSONALITY`, etc.) editable directly in the Unraid Docker GUI.

## 1. Install the Unraid Template (one-time)

Open the Unraid terminal (`>_`) and run:

```bash
mkdir -p /boot/config/plugins/dockerMan/templates-user
curl -fsSL https://raw.githubusercontent.com/lopezey/asa-local-ai/main/unraid/my-asa-local-ai.xml -o /boot/config/plugins/dockerMan/templates-user/my-asa-local-ai.xml
```

## 2. Add & Configure Asa in the Unraid GUI

1. In Unraid, go to the **Docker** tab → scroll down → click **Add Container**.
2. Under **Template**, select **`Asa-Local-AI`**.
3. Paste your **`Discord Bot Token`** and **`Discord Server (Guild) ID`**.
4. Leave `Ollama Model` and `Whisper STT Model` on **`auto`** (on a Ryzen 5 3600 + 32 GB RAM CPU-only server, Asa automatically picks `qwen3:4b-instruct` + `tiny.en`).
5. `Image Backend` defaults to **`pollinations`** (free, 0% CPU on Unraid, with local meme captions). The free tier allows one image every 45 seconds per network; Asa waits out the cooldown, or you can set `Pollinations API Key` to remove the limit. You can also set it to `sd-turbo`, `comfyui` (pointing `COMFYUI_URL` to a GPU PC), or `off`.
6. Click **Apply**.

> **Image tags:** The template uses `ghcr.io/lopezey/asa-local-ai:cpu` (~2 GB smaller, strips unused CUDA/ROCm libraries for CPU-only Unraid `docker.img` space). If you pass through an NVIDIA or AMD GPU, switch the Repository to `ghcr.io/lopezey/asa-local-ai:latest`.

First boot downloads `qwen3:4b-instruct` (~2.5 GB), `tiny.en`, and Kokoro voices into `/mnt/user/appdata/asa-local-ai/`. After that, you can manage Asa right from your Unraid Dashboard and edit any setting anytime by clicking her icon → **Edit**.
