"""Loopback-only, local Whisper speech recognition and Kokoro voice synthesis."""
import json
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
from urllib.request import urlretrieve

ROOT = Path(__file__).resolve().parent
# kokoro-onnx 0.4.9 passes integer speeds to the v1.1 export, which requires
# floats. The v1.0 export uses the compatible tokens/float-speed interface.
MODELS = ROOT / "models" / "v1.0"
BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
os.environ.setdefault("ONNX_PROVIDER", "CPUExecutionProvider")
# Read only local speech settings; never import the Discord token.
env_path = ROOT.parent / ".env"
if env_path.exists():
    for line in env_path.read_text(encoding="utf-8-sig").splitlines():
        key, sep, value = line.partition("=")
        if sep and key.strip() in {"SPEECH_PORT", "WHISPER_MODEL"}:
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))

def model_file(name):
    MODELS.mkdir(parents=True, exist_ok=True)
    path = MODELS / name
    if not path.exists():
        print(f"Downloading {name} (one-time setup)...", flush=True)
        tmp = path.with_suffix(path.suffix + ".part")
        urlretrieve(BASE + name, tmp)
        tmp.replace(path)
    return str(path)

def main():
    import numpy as np
    from faster_whisper import WhisperModel
    from kokoro_onnx import Kokoro

    print("Loading Whisper (first run downloads model)...", flush=True)
    model = os.getenv("WHISPER_MODEL", "base.en")
    if model == "auto":
        model = "base.en"
    whisper = WhisperModel(model, device="cpu", compute_type="int8",
                           cpu_threads=min(8, os.cpu_count() or 4))
    print("Loading Kokoro...", flush=True)
    kokoro = Kokoro(model_file("kokoro-v1.0.onnx"), model_file("voices-v1.0.bin"))
    voices = set(kokoro.get_voices())
    # Interpolate the installed speakers' style vectors before synthesis.
    # This keeps prosody in one voice throughout the sentence.
    styles = {}
    if {"af_bella", "af_sky", "af_nicole"} <= voices:
        styles["asa"] = (0.52 * kokoro.get_voice_style("af_bella")
                         + 0.32 * kokoro.get_voice_style("af_sky")
                         + 0.16 * kokoro.get_voice_style("af_nicole")).astype(np.float32)
        voices.add("asa")
    kokoro.create("Hey, you made it!", voice=styles.get("asa", "af_heart"), lang="en-us")

    synth_mina = None
    lux_dir = ROOT / "models" / "luxtts"
    mina_ref = ROOT / "models" / "mina_ref.wav"
    mina_txt = ROOT / "models" / "mina_ref.txt"
    mina_npz = lux_dir / "mina.npz"
    # Quality knobs: upstream recommends 8 solver steps and t_shift 0.9.
    mina_steps = max(2, min(16, int(os.getenv("MINA_STEPS", "6"))))
    if mina_npz.exists() or mina_ref.exists():
        try:
            import onnxruntime as ort
            import librosa
            from luxtts_onnx import LuxTTSOnnx

            print("Loading Mina voice clone...", flush=True)
            lux = LuxTTSOnnx(model_dir=str(lux_dir), provider="cpu", num_threads=1)
            opts = ort.SessionOptions()
            opts.inter_op_num_threads = 1
            opts.intra_op_num_threads = min(8, os.cpu_count() or 4)
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            for part in ("text_encoder", "fm_decoder", "vocos"):
                setattr(lux, part, ort.InferenceSession(
                    str(lux_dir / f"{part}.onnx"), sess_options=opts, providers=["CPUExecutionProvider"]))
            # Re-encode whenever the reference audio or its transcript changes.
            stale = mina_ref.exists() and (not mina_npz.exists() or max(
                mina_ref.stat().st_mtime,
                mina_txt.stat().st_mtime if mina_txt.exists() else 0) > mina_npz.stat().st_mtime)
            if stale:
                transcript = (mina_txt.read_text(encoding="utf-8").strip() if mina_txt.exists()
                              else "Maybe teachers aren't totally useless after all.")
                mina_prompt = lux.encode_prompt(audio_path=str(mina_ref), transcript=transcript, duration=15.0)
                lux.save_prompt(mina_prompt, str(mina_npz))
                print(f"Encoded Mina reference ({int(mina_prompt['prompt_features_len'])} frames).", flush=True)
            else:
                mina_prompt = lux.load_prompt(str(mina_npz))

            def _synth_mina(phrase: str, speed: float = 1.0):
                clean = phrase.strip()
                if clean and clean[-1] not in ".!?,;:":
                    clean += "."
                if not lux.tokenizer.texts_to_token_ids([clean])[0]:
                    return np.zeros(240, dtype=np.float32), 24000
                # Library path: divide by 1.3 because lux.generate multiplies speed * 1.3 internally.
                a48 = lux.generate(clean, mina_prompt, num_steps=mina_steps, t_shift=0.9,
                                   guidance_scale=3.0, speed=speed / 1.3)
                out_24k = librosa.resample(a48.astype(np.float32), orig_sr=48000, target_sr=24000)
                fade = min(160, len(out_24k) // 8)
                if fade > 0:
                    ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
                    out_24k[:fade] *= ramp
                    out_24k[-fade:] *= ramp[::-1]
                return np.clip(out_24k, -1.0, 1.0), 24000

            _synth_mina("Hey, what's up?")
            synth_mina = _synth_mina
            voices.add("mina")
        except Exception as exc:
            print(f"Mina clone unavailable ({type(exc).__name__}: {exc}); falling back to Kokoro voices.", flush=True)
    stt_lock, tts_lock = Lock(), Lock()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # Do not log conversation content.
        def reply(self, status, data, content_type="application/json"):
            if isinstance(data, dict):
                data = json.dumps(data).encode()
            try:
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except ConnectionError:
                # Barge-in or /leave can cancel an in-flight local request.
                pass
        def do_GET(self):
            if self.path == "/health":
                self.reply(200, {"ready": True, "voices": sorted(voices), "whisper": model})
            else:
                self.reply(404, {"error": "not found"})
        def do_POST(self):
            try:
                n = int(self.headers.get("Content-Length", "0"))
                if not 0 < n <= 2_000_000:
                    return self.reply(400, {"error":"invalid body size"})
                data = self.rfile.read(n)
                if self.path == "/transcribe":
                    if n % 2:
                        return self.reply(400, {"error":"invalid PCM"})
                    samples = np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768
                    with stt_lock:
                        segments, _ = whisper.transcribe(samples, language="en",
                            beam_size=1, temperature=0.0, without_timestamps=True,
                            vad_filter=True, condition_on_previous_text=False)
                        text = " ".join(s.text.strip() for s in segments).strip()
                    return self.reply(200, {"text": text})
                if self.path == "/speak":
                    obj = json.loads(data)
                    text, voice = str(obj["text"]).strip(), obj["voice"]
                    if not text or len(text) > 500 or voice not in voices:
                        return self.reply(400, {"error":"invalid text or voice"})
                    speed = min(1.3, max(0.8, float(obj.get("speed", 1.0))))
                    with tts_lock:
                        if voice == "mina" and synth_mina is not None:
                            audio, rate = synth_mina(text, speed=speed)
                        else:
                            audio, rate = kokoro.create(text, voice=styles.get(voice, voice),
                                                        speed=speed, lang="en-us")
                    if rate != 24000:
                        raise ValueError("Unexpected Kokoro sample rate")
                    pcm = np.rint(np.clip(audio, -1, 0.999969) * 32768).astype("<i2").tobytes()
                    return self.reply(200, pcm, "application/octet-stream")
                if self.path == "/imagine":
                    obj = json.loads(data)
                    prompt = str(obj.get("prompt", "")).strip()[:420]
                    if not prompt:
                        return self.reply(400, {"error": "empty prompt"})
                    try:
                        import io
                        import torch
                        from diffusers import AutoPipelineForText2Image
                    except Exception:
                        return self.reply(501, {"error": "SD-Turbo requires diffusers + torch installed in .venv (pip install diffusers transformers accelerate torch)."})
                    if not hasattr(Handler, "_sd_turbo"):
                        print("Loading SD-Turbo (first run downloads model)...", flush=True)
                        device = "cuda" if torch.cuda.is_available() else "cpu"
                        dtype = torch.float16 if device == "cuda" else torch.float32
                        pipe = AutoPipelineForText2Image.from_pretrained("stabilityai/sd-turbo", torch_dtype=dtype)
                        pipe.to(device)
                        Handler._sd_turbo = (pipe, device)
                    pipe, device = Handler._sd_turbo
                    with tts_lock:
                        image = pipe(prompt=prompt, num_inference_steps=4, guidance_scale=0.0, width=512, height=512).images[0]
                    buf = io.BytesIO()
                    image.save(buf, format="PNG")
                    return self.reply(200, buf.getvalue(), "image/png")
                self.reply(404, {"error":"not found"})
            except Exception as exc:
                print(f"Local speech error: {type(exc).__name__}", flush=True)
                self.reply(500, {"error":"Local speech error; check terminal."})
    port = int(os.getenv("SPEECH_PORT", "8765"))
    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        print(f"Speech server ready at http://127.0.0.1:{port}", flush=True)
        server.serve_forever()

if __name__ == "__main__":
    main()
