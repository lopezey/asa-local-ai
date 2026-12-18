"""Build a clean multi-line voice-clone reference from a long voice-lines recording.

Usage: python tools/build_voice_ref.py <source.wav> <out_prefix> [target_seconds]
Writes <out_prefix>.wav (24 kHz mono) and <out_prefix>.txt (exact transcript),
plus <out_prefix>_candidates.txt listing every usable line it found.
"""
import sys
import numpy as np
import librosa
import soundfile as sf
from faster_whisper import WhisperModel

src, out_prefix = sys.argv[1], sys.argv[2]
target = float(sys.argv[3]) if len(sys.argv) > 3 else 11.0

audio16, _ = librosa.load(src, sr=16000, mono=True)
audio24, _ = librosa.load(src, sr=24000, mono=True)
print(f"source: {len(audio16) / 16000:.0f}s", flush=True)

try:
    model = WhisperModel("small.en", device="cpu", compute_type="int8", cpu_threads=8)
except Exception:
    model = WhisperModel("base.en", device="cpu", compute_type="int8", cpu_threads=8)

segments, _ = model.transcribe(audio16, language="en", beam_size=5, vad_filter=True,
                               condition_on_previous_text=False, word_timestamps=True)
segs = list(segments)
print(f"transcribed {len(segs)} segments", flush=True)

cands = []
for i, s in enumerate(segs):
    text = s.text.strip()
    dur = s.end - s.start
    words = len(text.split())
    if not (1.4 <= dur <= 7.5) or words < 4:
        continue
    if s.avg_logprob < -0.45 or s.no_speech_prob > 0.3 or s.compression_ratio > 2.2:
        continue
    if any(ch in text for ch in "[]()*♪"):
        continue
    # Keep a little air, but never bleed into neighbouring lines.
    prev_end = segs[i - 1].end if i > 0 else 0.0
    next_start = segs[i + 1].start if i + 1 < len(segs) else s.end + 1
    start = max(s.start - 0.06, (prev_end + s.start) / 2)
    end = min(s.end + 0.12, (s.end + next_start) / 2)
    clip = audio24[int(start * 24000):int(end * 24000)]
    if len(clip) < 24000:
        continue
    rms = float(np.sqrt(np.mean(clip ** 2)))
    peak = float(np.max(np.abs(clip)))
    # Speech density: fraction of 20 ms frames clearly above the noise floor.
    frames = librosa.feature.rms(y=clip, frame_length=480, hop_length=480)[0]
    density = float(np.mean(frames > max(0.02, 0.25 * np.median(frames))))
    cands.append(dict(start=start, end=end, text=text, rms=rms, peak=peak,
                      density=density, logprob=s.avg_logprob, clip=clip))

if not cands:
    sys.exit("no usable lines found")

med = float(np.median([c["rms"] for c in cands]))
for c in cands:
    # Prefer confident transcripts, normal speaking level (no screams/whispers), dense speech.
    level_penalty = abs(np.log(c["rms"] / med))
    c["score"] = c["logprob"] * 2 - level_penalty + c["density"] - (0.5 if c["peak"] > 0.98 else 0)

ranked = sorted(cands, key=lambda c: c["score"], reverse=True)
with open(out_prefix + "_candidates.txt", "w", encoding="utf-8") as f:
    for c in ranked:
        f.write(f"{c['score']:+.2f}  {c['start']:7.1f}s  {c['end'] - c['start']:.1f}s  {c['text']}\n")

picked, total = [], 0.0
for c in ranked:
    d = c["end"] - c["start"]
    if total + d > target + 1.0:
        continue
    picked.append(c)
    total += d
    if total >= target:
        break
picked.sort(key=lambda c: c["start"])

gap = np.zeros(int(0.25 * 24000), dtype=np.float32)
parts = []
for c in picked:
    clip = c["clip"].astype(np.float32)
    # Level-match each line so the clone hears one consistent voice.
    clip = clip * (med / max(c["rms"], 1e-4))
    fade = 240
    clip[:fade] *= np.linspace(0, 1, fade)
    clip[-fade:] *= np.linspace(1, 0, fade)
    parts += [clip, gap]
ref = np.concatenate(parts[:-1])
ref = ref / max(1.0, float(np.max(np.abs(ref))) / 0.95)
sf.write(out_prefix + ".wav", ref, 24000, subtype="PCM_16")
transcript = " ".join(c["text"] for c in picked)
with open(out_prefix + ".txt", "w", encoding="utf-8") as f:
    f.write(transcript)
print(f"usable lines: {len(cands)}; picked {len(picked)} = {len(ref) / 24000:.1f}s")
print("transcript:", transcript)
