// Engine binary install, the engine plugin manifest, and role links into the engine runtime.
import fs from 'node:fs';
import path from 'node:path';
import { ENGINE_BIN } from '../../lib/paths.mjs';
import { ensureDir, writeAtomic, readJson, writeJson } from '../../lib/fsutil.mjs';
import { expandHome } from '../../lib/paths.mjs';

export const DEFAULT_REPO = 'Ash-code183/0to1-mission-control';

/** Release asset URL for one platform. Pure. */
export function releaseUrl({ version, platform = process.platform, arch = process.arch, repo = process.env.MC_REPO || DEFAULT_REPO }) {
  const os = { linux: 'linux', darwin: 'darwin' }[platform];
  const cpu = { x64: 'x64', arm64: 'arm64' }[arch];
  if (!os) throw new Error(`no engine build for this system (${platform}). Supported: linux, darwin.`);
  if (!cpu) throw new Error(`no engine build for this CPU (${arch}). Supported: x64, arm64.`);
  return `https://github.com/${repo}/releases/download/v${String(version).replace(/^v/, '')}/mc-engine-${os}-${cpu}`;
}

const engineState = (p) => path.join(p.state, 'engine.json');

/**
 * Install the engine binary into <home>/bin/mc-engine.
 * source: a local file (copied) or nothing (download the release for `version`).
 * → { installed: bool, from, skipped?: reason }
 */
export async function installEngine(p, { source, version, force = false, fetchImpl = fetch } = {}) {
  const dest = path.join(p.bin, ENGINE_BIN);
  const prev = readJson(engineState(p), {});
  ensureDir(p.bin);
  if (source) {
    const src = path.resolve(expandHome(source));
    if (!fs.existsSync(src)) throw new Error(`engine binary not found: ${src}`);
    if (src !== dest) {
      const tmp = `${dest}.tmp-${process.pid}`;
      fs.copyFileSync(src, tmp);
      fs.chmodSync(tmp, 0o755);
      fs.renameSync(tmp, dest);
    }
    writeJson(engineState(p), { version, from: src, installedAt: new Date().toISOString() });
    return { installed: true, from: src };
  }
  if (!force && fs.existsSync(dest) && (prev.version === version || !prev.version)) {
    return { installed: false, skipped: 'already installed', from: prev.from };
  }
  const url = releaseUrl({ version });
  const res = await fetchImpl(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download failed (HTTP ${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024) throw new Error(`download is too small to be the engine: ${url}`);
  const tmp = `${dest}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, buf, { mode: 0o755 });
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, dest);
  writeJson(engineState(p), { version, from: url, installedAt: new Date().toISOString() });
  return { installed: true, from: url };
}

/** Plugin rows from enabled modules: [{id, dir, version, grants, module}] */
export function pluginRows(mods) {
  const rows = [];
  for (const m of mods) for (const pl of m.plugins ?? []) {
    rows.push({ id: pl.id, dir: path.resolve(m.dir, pl.path), version: pl.version || '1.0.0', grants: pl.grants ?? [], module: m.id });
  }
  return rows;
}

/** Engine plugin manifest text. Pure. */
export function renderEngineManifest(rows) {
  if (!rows.length) return 'plugins: []\n';
  let out = 'plugins:\n';
  for (const r of rows) {
    out += `  - id: ${r.id}\n    name: ${r.dir}\n    version: ${r.version}\n`;
    if (r.grants?.length) out += `    grants: [${r.grants.join(', ')}]\n`;
  }
  return out;
}

/** Write <home>/engine/<manifest>. Plugin folders that do not exist are left out. → {written, skipped} */
export function writeEngineManifest(p, mods) {
  const all = pluginRows(mods);
  const seen = new Set();
  const written = [];
  const skipped = [];
  for (const r of all) {
    if (seen.has(r.id)) { skipped.push({ ...r, reason: 'duplicate id' }); continue; }
    if (!fs.existsSync(r.dir)) { skipped.push({ ...r, reason: 'folder missing' }); continue; }
    seen.add(r.id);
    written.push(r);
  }
  writeAtomic(p.engineManifest, renderEngineManifest(written), 0o644);
  return { written, skipped };
}

/** Arguments for the engine's start subcommand (engine-internal CLI). */
export function engineStartArgs(cfg) {
  return ['start', '--no-open', '--port', String(cfg.server.port), '--bind', cfg.server.bind];
}

/** Role folders inside the unpacked engine runtime: <home>/engine/runtime/<version>/plugin/agents */
export function runtimeAgentDirs(p) {
  const base = path.join(p.engineHome, 'runtime');
  let versions = [];
  try { versions = fs.readdirSync(base); } catch { return []; }
  return versions.map((v) => path.join(base, v, 'plugin', 'agents')).filter((d) => fs.existsSync(d));
}

/**
 * Symlink each enabled module's "roles" files into the engine runtime so the dashboard role menu
 * shows them. Idempotent. Never replaces a real file or a link that points outside the app.
 */
export function linkRoles(p, mods, app) {
  const res = { linked: [], kept: [], skipped: [] };
  for (const dir of runtimeAgentDirs(p)) {
    for (const m of mods) for (const rel of m.roles ?? []) {
      const src = path.resolve(m.dir, rel);
      const link = path.join(dir, path.basename(rel));
      if (!fs.existsSync(src)) { res.skipped.push({ link, reason: 'role file missing' }); continue; }
      let st = null;
      try { st = fs.lstatSync(link); } catch { /* free */ }
      if (st) {
        if (!st.isSymbolicLink()) { res.skipped.push({ link, reason: 'a file with this name exists' }); continue; }
        const cur = path.resolve(dir, fs.readlinkSync(link));
        if (cur === src) { res.kept.push(link); continue; }
        if (!isInside(cur, app)) { res.skipped.push({ link, reason: 'link points outside the app' }); continue; }
        fs.unlinkSync(link);
      }
      fs.symlinkSync(src, link);
      res.linked.push(link);
    }
  }
  return res;
}

export function isInside(file, dir) {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
