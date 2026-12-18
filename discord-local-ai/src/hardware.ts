import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import os from "node:os";

export interface HardwareProfile {
  tier: "high-gpu" | "mid-gpu" | "cpu-32g" | "cpu-low";
  vramGb: number;
  ramGb: number;
  gpuName: string;
  recommendedModel: string;
  recommendedWhisper: string;
  recommendedVoice: string;
}

function detectGpu(): { vramGb: number; name: string } {
  // 1. Try NVIDIA (Windows & Linux)
  try {
    const out = execFileSync("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], {
      encoding: "utf8",
      timeout: 2500,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    const first = out.split(/\r?\n/)[0];
    if (first) {
      const [name, mbStr] = first.split(",").map(s => s.trim());
      const mb = Number(mbStr);
      if (Number.isFinite(mb) && mb > 0) return { vramGb: Math.round((mb / 1024) * 10) / 10, name };
    }
  } catch {
    // Not NVIDIA or nvidia-smi unavailable.
  }

  // 2. Try Linux AMD/DRM sysfs (Unraid / Ubuntu)
  if (process.platform === "linux") {
    try {
      for (const entry of readdirSync("/sys/class/drm")) {
        if (!/^card\d+$/.test(entry)) continue;
        const p = `/sys/class/drm/${entry}/device/mem_info_vram_total`;
        try {
          const bytes = Number(readFileSync(p, "utf8").trim());
          if (Number.isFinite(bytes) && bytes > 512 * 1024 * 1024) {
            return { vramGb: Math.round((bytes / 1024 ** 3) * 10) / 10, name: "Linux GPU" };
          }
        } catch {
          // Card has no dedicated VRAM sysfs file.
        }
      }
    } catch {
      // No /sys/class/drm.
    }
  }

  // 3. Try Windows CIM (AMD / Intel / NVIDIA)
  if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-Command", "Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM | ConvertTo-Json -Compress"],
        { encoding: "utf8", timeout: 3500, stdio: ["ignore", "pipe", "ignore"] }
      ).trim();
      if (out) {
        const raw = JSON.parse(out) as { Name?: string; AdapterRAM?: number } | { Name?: string; AdapterRAM?: number }[];
        const list = Array.isArray(raw) ? raw : [raw];
        let best = { vramGb: 0, name: "CPU" };
        for (const gpu of list) {
          const name = gpu.Name || "";
          if (/microsoft basic|virtual|remote|parsec/i.test(name)) continue;
          // Note: WMI AdapterRAM caps at 4 GiB (0xFFFFFFFF) for >=4 GB cards.
          const gb = gpu.AdapterRAM ? Math.round((gpu.AdapterRAM / 1024 ** 3) * 10) / 10 : 0;
          const estimatedGb = gb >= 3.9 && /RX\s*(?:7900|7800|6900|6800)|RTX\s*(?:3080|3090|4070|4080|4090|5070|5080|5090)/i.test(name) ? 12 : gb;
          if (estimatedGb > best.vramGb) best = { vramGb: estimatedGb, name };
        }
        if (best.vramGb > 0) return best;
      }
    } catch {
      // Ignore WMI errors.
    }
  }

  return { vramGb: 0, name: "CPU-only" };
}

export function detectHardwareProfile(): HardwareProfile {
  const ramGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const gpu = detectGpu();

  if (gpu.vramGb >= 12) {
    return {
      tier: "high-gpu",
      vramGb: gpu.vramGb,
      ramGb,
      gpuName: gpu.name,
      recommendedModel: "qwen3:8b",
      recommendedWhisper: "base.en",
      recommendedVoice: "asa"
    };
  }
  if (gpu.vramGb >= 6) {
    return {
      tier: "mid-gpu",
      vramGb: gpu.vramGb,
      ramGb,
      gpuName: gpu.name,
      recommendedModel: "qwen3:4b-instruct",
      recommendedWhisper: "base.en",
      recommendedVoice: "asa"
    };
  }
  if (ramGb >= 16) {
    return {
      tier: "cpu-32g",
      vramGb: gpu.vramGb,
      ramGb,
      gpuName: gpu.name,
      recommendedModel: "qwen3:4b-instruct",
      recommendedWhisper: "tiny.en",
      recommendedVoice: "asa"
    };
  }
  return {
    tier: "cpu-low",
    vramGb: gpu.vramGb,
    ramGb,
    gpuName: gpu.name,
    recommendedModel: "qwen3:1.7b",
    recommendedWhisper: "tiny.en",
    recommendedVoice: "asa"
  };
}
