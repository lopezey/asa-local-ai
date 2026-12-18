/**
 * Server butler: Asa watches the Unraid box she runs on and speaks up when a disk runs hot or
 * full, a container dies, or a parity check finishes. Read-only: it only ever reads Unraid's
 * status files and sends GET requests to Docker.
 *
 * Sources (all optional, each skipped when missing):
 *   UNRAID_STATE_DIR  Unraid's /var/local/emhttp mounted read-only (disks.ini, var.ini)
 *   DOCKER_SOCKET     /var/run/docker.sock mounted read-only
 *   /proc/meminfo     the host's memory (containers see the host's numbers)
 */
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";

export interface DiskInfo {
  name: string;
  type: string; // Parity, Data, Cache, Flash
  status: string; // DISK_OK, DISK_NP, DISK_DSBL, ...
  temp: number | null; // °C, null when spun down or unknown
  sizeKb: number;
  freeKb: number;
  errors: number;
}

export interface ParityInfo {
  running: boolean;
  action: string;
  progressPct: number;
  lastErrors: number;
}

export interface ContainerInfo {
  name: string;
  state: string; // running, exited, restarting, paused, dead, created
  status: string; // "Up 3 hours (healthy)", "Exited (1) 2 minutes ago"
  exitCode: number | null;
  memBytes?: number;
}

export interface Snapshot {
  at: number;
  serverName: string;
  disks: DiskInfo[];
  parity?: ParityInfo;
  containers: ContainerInfo[];
  memory?: { totalKb: number; availableKb: number };
  sources: string[];
}

// ---- Unraid state files ----

/** Unraid's emhttp .ini files: [section] headers and key="value" lines. */
export function parseIni(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = { "": {} };
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const head = line.match(/^\[\s*"?([^"\]]+)"?\s*\]$/);
    if (head) {
      section = head[1];
      out[section] ||= {};
      continue;
    }
    const kv = line.match(/^([\w.-]+)\s*=\s*"?(.*?)"?$/);
    if (kv) out[section][kv[1]] = kv[2];
  }
  return out;
}

const num = (v: string | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function disksFromIni(ini: Record<string, Record<string, string>>): DiskInfo[] {
  const disks: DiskInfo[] = [];
  for (const [section, d] of Object.entries(ini)) {
    if (!section || !d.name) continue;
    // Empty slots have no device and DISK_NP status.
    if (!d.device && /NP/.test(d.status || "")) continue;
    const temp = Number(d.temp);
    disks.push({
      name: d.name,
      type: d.type || "",
      status: d.status || "",
      temp: d.temp && d.temp !== "*" && Number.isFinite(temp) ? temp : null,
      sizeKb: num(d.fsSize),
      freeKb: num(d.fsFree),
      errors: num(d.numErrors)
    });
  }
  return disks;
}

export function parityFromIni(v: Record<string, string>): ParityInfo | undefined {
  if (!("mdResyncPos" in v) && !("mdResync" in v)) return undefined;
  const pos = num(v.mdResyncPos);
  const size = num(v.mdResyncSize) || num(v.mdResync);
  return {
    running: pos > 0,
    action: v.mdResyncAction || "check",
    progressPct: pos > 0 && size > 0 ? Math.min(100, Math.round((pos / size) * 1000) / 10) : 0,
    lastErrors: num(v.sbSyncErrs)
  };
}

// ---- Docker (GET only) ----

function dockerGet<T>(socketPath: string, path: string, timeoutMs = 5000): Promise<T> {
  return new Promise((resolvePromise, reject) => {
    const req = request({ socketPath, path, method: "GET", timeout: timeoutMs }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", c => (body += c));
      res.on("end", () => {
        if ((res.statusCode || 500) >= 400) return reject(Error(`Docker ${path} HTTP ${res.statusCode}`));
        try {
          resolvePromise(JSON.parse(body) as T);
        } catch (err) {
          reject(err as Error);
        }
      });
    });
    req.on("timeout", () => req.destroy(Error("Docker request timed out")));
    req.on("error", reject);
    req.end();
  });
}

export function containerFromDocker(c: { Names?: string[]; State?: string; Status?: string }): ContainerInfo {
  const exit = (c.Status || "").match(/Exited \((-?\d+)\)/);
  return {
    name: (c.Names?.[0] || "?").replace(/^\//, ""),
    state: c.State || "unknown",
    status: c.Status || "",
    exitCode: exit ? Number(exit[1]) : null
  };
}

// ---- Snapshot ----

export function butlerConfig() {
  const stateDir = process.env.UNRAID_STATE_DIR || ["/host/emhttp", "/var/local/emhttp"].find(d => existsSync(d + "/disks.ini")) || "";
  const socket = process.env.DOCKER_SOCKET || (existsSync("/var/run/docker.sock") ? "/var/run/docker.sock" : "");
  return {
    stateDir,
    socket,
    enabled: !!(stateDir || socket),
    hotC: Number(process.env.BUTLER_DISK_TEMP_C) || 50,
    fullPct: Number(process.env.BUTLER_DISK_FULL_PCT) || 90,
    intervalMs: (Number(process.env.BUTLER_INTERVAL_S) || 60) * 1000
  };
}

export async function takeSnapshot(cfg = butlerConfig(), withMemory = false): Promise<Snapshot> {
  const snap: Snapshot = { at: Date.now(), serverName: process.env.SERVER_NAME || "", disks: [], containers: [], sources: [] };
  if (cfg.stateDir) {
    try {
      snap.disks = disksFromIni(parseIni(readFileSync(cfg.stateDir + "/disks.ini", "utf8")));
      snap.sources.push("disks");
    } catch {
      // disks.ini unreadable: leave disks empty.
    }
    try {
      const v = parseIni(readFileSync(cfg.stateDir + "/var.ini", "utf8"))[""];
      snap.parity = parityFromIni(v);
      snap.serverName ||= v.NAME || "";
    } catch {
      // var.ini unreadable: no parity info.
    }
  }
  if (cfg.socket) {
    try {
      const list = await dockerGet<{ Id: string; Names?: string[]; State?: string; Status?: string }[]>(cfg.socket, "/containers/json?all=1");
      snap.containers = list.map(containerFromDocker);
      snap.sources.push("docker");
      if (withMemory) {
        await Promise.all(
          list.map(async (c, i) => {
            if (c.State !== "running") return;
            const s = await dockerGet<{ memory_stats?: { usage?: number; stats?: { inactive_file?: number; cache?: number } } }>(
              cfg.socket,
              `/containers/${c.Id}/stats?stream=false&one-shot=true`,
              8000
            ).catch(() => null);
            const m = s?.memory_stats;
            if (m?.usage) snap.containers[i].memBytes = m.usage - (m.stats?.inactive_file ?? m.stats?.cache ?? 0);
          })
        );
      }
    } catch {
      // Docker unreachable: no containers.
    }
  }
  try {
    const mem = readFileSync("/proc/meminfo", "utf8");
    const total = Number(mem.match(/MemTotal:\s+(\d+)/)?.[1]);
    const avail = Number(mem.match(/MemAvailable:\s+(\d+)/)?.[1]);
    if (total && avail) snap.memory = { totalKb: total, availableKb: avail };
  } catch {
    // Not Linux.
  }
  snap.serverName ||= "the server";
  return snap;
}

const gb = (kb: number) => (kb / 1024 / 1024).toFixed(kb > 100 * 1024 * 1024 ? 0 : 1);
const usedPct = (d: DiskInfo) => (d.sizeKb > 0 ? Math.round(((d.sizeKb - d.freeKb) / d.sizeKb) * 100) : null);

/** Plain-text status for the chat model and /server. */
export function describeSnapshot(s: Snapshot): string {
  const lines: string[] = [`Server: ${s.serverName}`];
  if (s.memory) {
    const used = s.memory.totalKb - s.memory.availableKb;
    lines.push(`RAM: ${gb(used)} GB used of ${gb(s.memory.totalKb)} GB (${gb(s.memory.availableKb)} GB available)`);
  }
  if (s.parity) {
    lines.push(
      s.parity.running
        ? `Parity ${s.parity.action}: running, ${s.parity.progressPct}% done`
        : `Parity: idle (last check found ${s.parity.lastErrors} errors)`
    );
  }
  for (const d of s.disks) {
    const pct = usedPct(d);
    const bits = [
      d.temp === null ? "spun down" : `${d.temp}°C`,
      pct !== null ? `${pct}% full (${gb(d.freeKb)} GB free)` : "",
      d.status && d.status !== "DISK_OK" ? `status ${d.status}` : "",
      d.errors ? `${d.errors} errors` : ""
    ].filter(Boolean);
    lines.push(`Disk ${d.name}${d.type ? ` (${d.type})` : ""}: ${bits.join(", ")}`);
  }
  if (s.containers.length) {
    const byMem = [...s.containers].sort((a, b) => (b.memBytes || 0) - (a.memBytes || 0));
    for (const c of byMem) {
      const mem = c.memBytes ? `, using ${(c.memBytes / 1024 ** 3).toFixed(1)} GB RAM` : "";
      lines.push(`Container ${c.name}: ${c.state} (${c.status})${mem}`);
    }
  }
  if (!s.sources.length) lines.push("(no Unraid or Docker access: mount /var/local/emhttp and /var/run/docker.sock read-only)");
  return lines.join("\n");
}

// ---- Alerts ----

export interface AlertMemory {
  hot: Set<string>;
  full: Set<string>;
}

export function newAlertMemory(): AlertMemory {
  return { hot: new Set(), full: new Set() };
}

/**
 * What changed between two snapshots that's worth a message. `mem` remembers which disks were
 * already reported hot or full, so each problem is reported once until it clears.
 */
export function diffAlerts(prev: Snapshot | undefined, next: Snapshot, cfg: { hotC: number; fullPct: number }, mem: AlertMemory): string[] {
  const out: string[] = [];
  for (const d of next.disks) {
    if (d.temp !== null && d.temp >= cfg.hotC && !mem.hot.has(d.name)) {
      mem.hot.add(d.name);
      out.push(`🌡️ ${d.name} is running hot: ${d.temp}°C`);
    } else if (mem.hot.has(d.name) && (d.temp === null || d.temp <= cfg.hotC - 3)) {
      mem.hot.delete(d.name);
    }
    const pct = usedPct(d);
    if (pct !== null && pct >= cfg.fullPct && !mem.full.has(d.name)) {
      mem.full.add(d.name);
      out.push(`💾 ${d.name} is ${pct}% full (${gb(d.freeKb)} GB left)`);
    } else if (mem.full.has(d.name) && pct !== null && pct < cfg.fullPct - 2) {
      mem.full.delete(d.name);
    }
    const before = prev?.disks.find(x => x.name === d.name);
    if (before && before.status === "DISK_OK" && d.status !== "DISK_OK") out.push(`⚠️ ${d.name} changed to ${d.status}`);
    if (before && d.errors > before.errors) out.push(`⚠️ ${d.name} has ${d.errors} read/write errors (was ${before.errors})`);
  }
  if (prev?.parity && next.parity) {
    if (!prev.parity.running && next.parity.running) out.push(`🔄 parity ${next.parity.action} started`);
    if (prev.parity.running && !next.parity.running) {
      out.push(next.parity.lastErrors ? `⚠️ parity check finished with ${next.parity.lastErrors} errors` : "✅ parity check finished, 0 errors");
    }
  }
  if (prev) {
    for (const c of next.containers) {
      const before = prev.containers.find(x => x.name === c.name);
      if (!before) continue;
      if (before.state === "running" && c.state === "exited") {
        const clean = c.exitCode === 0 || c.exitCode === 143;
        out.push(clean ? `⏹️ ${c.name} stopped` : `💥 ${c.name} crashed (exit code ${c.exitCode ?? "?"})`);
      } else if (before.state !== "restarting" && c.state === "restarting") {
        out.push(`🔁 ${c.name} is stuck restarting`);
      } else if (!/unhealthy/.test(before.status) && /unhealthy/.test(c.status)) {
        out.push(`🤒 ${c.name} is unhealthy`);
      } else if (before.state !== "running" && c.state === "running" && before.exitCode !== 0 && before.exitCode !== 143 && before.exitCode !== null) {
        out.push(`✅ ${c.name} is back up`);
      }
    }
  }
  return out;
}

/** Questions about the server itself ("is plex down?", "what's eating my ram"). */
export function asksAboutServer(text: string, serverName = ""): boolean {
  const named = serverName && serverName !== "the server" ? new RegExp(`\\b${serverName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text) : false;
  return (
    named ||
    /\b(?:server|unraid|nas|docker|containers?|parity|array|disks?|drives?|hdd|ssd|ram|memory|cpu|uptime|plex|jellyfin|emby|sonarr|radarr|lidarr|prowlarr|qbit\w*|sabnzbd|nextcloud|immich|home\s*assistant|pihole|pi-hole|adguard|minecraft)\b/i.test(text) &&
      /\b(?:down|up|running|working|dead|crash\w*|status|hot|temp\w*|full|space|eating|using|usage|ok|okay|alive|check|how'?s|what'?s|is|are)\b/i.test(text)
  );
}
