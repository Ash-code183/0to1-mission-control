// Where the video crew lives and how we fetch it. The crew is a separate public repo; we do not copy it.
import fs from 'node:fs';
import path from 'node:path';

export const REPO_URL = 'https://github.com/Ash-code183/brand-video-crew';
export const KEY_NAMES = ['VENICE_API_KEY', 'PEXELS_API_KEY', 'PIXABAY_API_KEY', 'GETXAPI_KEY'];

export function crewPaths(ctx) {
  const dir = path.join(ctx.paths.root, 'crews', 'video');
  return {
    dir,
    agents: path.join(dir, 'agents'),
    installer: path.join(dir, 'install.sh'),
    vk: path.join(dir, 'skills', 'producing-brand-videos', 'scripts', 'vk'),
    wrapper: path.join(ctx.paths.bin, 'vk'),
  };
}

export function isCloned(ctx) {
  return fs.existsSync(path.join(crewPaths(ctx).dir, '.git'));
}

export function listAgents(ctx) {
  const { agents } = crewPaths(ctx);
  return fs.existsSync(agents) ? fs.readdirSync(agents).filter((f) => f.endsWith('.md')).sort() : [];
}

/** Clone the crew, or update an existing clone (fast-forward only). Returns { ok, action, detail }. */
export function fetchCrew(ctx, { repo = process.env.MC_VIDEO_CREW_REPO || REPO_URL } = {}) {
  const { dir } = crewPaths(ctx);
  if (isCloned(ctx)) {
    const r = ctx.sh('git', ['-C', dir, 'pull', '--ff-only', '--depth', '1']);
    return { ok: r.code === 0, action: 'updated', detail: (r.stderr || r.stdout).trim() };
  }
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
    return { ok: false, action: 'blocked', detail: `${dir} exists and is not a git clone. Move it away, then run setup again.` };
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const r = ctx.sh('git', ['clone', '--depth', '1', repo, dir]);
  return { ok: r.code === 0, action: 'cloned', detail: (r.stderr || r.stdout).trim() };
}

/** <home>/bin/vk: gives the crew's `vk` tool the four media keys and nothing else. */
export function writeWrapper(ctx) {
  const { wrapper } = crewPaths(ctx);
  const script = path.join(ctx.app, 'modules', 'crews-video', 'bin', 'vk-wrap.mjs');
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  const body = `#!/bin/sh\n# Written by 0to1 setup (video crew). Loads the media keys for vk only.\nMC_HOME="\${MC_HOME:-${ctx.paths.root}}" exec node "${script}" "$@"\n`;
  fs.writeFileSync(wrapper, body, { mode: 0o755 });
  fs.chmodSync(wrapper, 0o755);
  return wrapper;
}
