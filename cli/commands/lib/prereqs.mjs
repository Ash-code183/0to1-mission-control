// Prerequisite checks with install hints per OS.
import fs from 'node:fs';

export const MIN_NODE = [22, 13];

export function nodeOk(version = process.versions.node, min = MIN_NODE) {
  const [maj, minr] = version.replace(/^v/, '').split('.').map(Number);
  return maj > min[0] || (maj === min[0] && minr >= min[1]);
}

/** 'brew' | 'apt' | 'dnf' | 'pacman' | 'other' */
export function packageManager(platform = process.platform, osRelease) {
  if (platform === 'darwin') return 'brew';
  let text = osRelease;
  if (text === undefined) {
    try { text = fs.readFileSync('/etc/os-release', 'utf8'); } catch { text = ''; }
  }
  const ids = (/^ID=(.*)$/m.exec(text)?.[1] || '') + ' ' + (/^ID_LIKE=(.*)$/m.exec(text)?.[1] || '');
  if (/debian|ubuntu/.test(ids)) return 'apt';
  if (/fedora|rhel|centos|amzn/.test(ids)) return 'dnf';
  if (/arch/.test(ids)) return 'pacman';
  return 'other';
}

const PKG = {
  brew: (n) => `brew install ${n}`,
  apt: (n) => `sudo apt-get install -y ${n}`,
  dnf: (n) => `sudo dnf install -y ${n}`,
  pacman: (n) => `sudo pacman -S ${n}`,
  other: (n) => `install ${n} with your package manager`,
};

export function installHint(name, pm = packageManager()) {
  switch (name) {
    case 'node':
      return pm === 'brew' ? 'brew install node@22' : 'Install Node.js 22.13 or newer: https://nodejs.org/en/download (or: curl -fsSL https://fnm.vercel.app/install | bash && fnm install 22)';
    case 'claude':
      return 'curl -fsSL https://claude.ai/install.sh | bash   (or: npm install -g @anthropic-ai/claude-code)';
    case 'docker':
      return pm === 'brew' ? 'brew install --cask docker' : 'https://docs.docker.com/engine/install/';
    case 'python3':
      return pm === 'brew' ? 'brew install python' : PKG[pm]('python3');
    case 'uv':
      return pm === 'brew' ? 'brew install uv' : 'curl -LsSf https://astral.sh/uv/install.sh | sh';
    default:
      return PKG[pm](name);
  }
}

/** → [{name, ok, warn?, detail, fix}] */
export function checkPrereqs(ctx) {
  const pm = packageManager(ctx.platform);
  const out = [];
  out.push({
    name: 'node >= 22.13',
    ok: nodeOk(),
    detail: `found ${process.versions.node}`,
    fix: installHint('node', pm),
  });
  for (const bin of ['git', 'tmux']) {
    const at = ctx.which(bin);
    out.push({ name: bin, ok: !!at, detail: at || 'not found', fix: installHint(bin, pm) });
  }
  const claude = ctx.which('claude');
  let detail = 'not found';
  let ok = false;
  if (claude) {
    const r = ctx.sh('claude', ['--version'], { timeout: 20000 });
    ok = r.code === 0;
    detail = ok ? r.stdout.trim().split('\n')[0] : `claude --version failed (exit ${r.code})`;
  }
  out.push({ name: 'claude CLI', ok, detail, fix: installHint('claude', pm) });
  for (const bin of ['docker', 'uv', 'python3']) {
    const at = ctx.which(bin);
    out.push({ name: `${bin} (optional)`, ok: true, warn: !at, detail: at || 'not found. Some modules need it.', fix: at ? undefined : installHint(bin, pm) });
  }
  return out;
}
