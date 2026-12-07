// Obscura: a fast Rust headless browser for agents (https://github.com/h4ckf0r0day/obscura, Apache-2.0).
// Not vendored. `0to1 connect obscura` installs a pinned release:
//   native  → download the release archive for this OS/arch, verify it against the release's SHA256SUMS,
//             unpack into <home>/tools/obscura/, write <home>/bin/obscura (needs glibc ≥ 2.35 on Linux)
//   docker  → when the native build cannot run (older glibc) or there is no build for this platform:
//             <home>/bin/obscura runs the official image pinned by digest
// Plus <home>/bin/obscura-private for private mode:
//   native → routes page traffic through private mode's egress guard (--proxy $HTTPS_PROXY), which
//            blocks and logs Anthropic / Claude / telemetry hosts
//   docker → the container cannot reach the host's guard, so those hostnames resolve to nowhere inside it
// Stealth is never turned on by these wrappers.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const OBSCURA = {
  version: '0.2.8',
  repo: 'h4ckf0r0day/obscura',
  image: 'h4ckf0r0day/obscura@sha256:526f593d77f74654635a7eb7213e48a62280f7bc44410a605a3178ec9ad34ae6',
  minGlibc: [2, 35],
};

export const PRIVATE_BLOCKED_HOSTS = [
  'anthropic.com', 'www.anthropic.com', 'api.anthropic.com', 'console.anthropic.com', 'docs.anthropic.com', 'statsig.anthropic.com',
  'claude.ai', 'www.claude.ai', 'api.claude.ai', 'claude.com', 'www.claude.com', 'code.claude.com', 'docs.claude.com', 'platform.claude.com', 'clau.de',
  'statsig.com', 'api.statsig.com', 'featuregates.org', 'statsigapi.net', 'sentry.io', 'datadoghq.com', 'datadoghq.eu', 'browser-intake-datadoghq.com',
];

/** Release archive name for a platform, or null when there is no native build. */
export function assetName(platform = process.platform, arch = process.arch) {
  const a = { arm64: 'aarch64', x64: 'x86_64' }[arch];
  const os = { linux: 'linux', darwin: 'macos' }[platform];
  return a && os ? `obscura-${a}-${os}.tar.gz` : null;
}

export function releaseUrl(file, { version = OBSCURA.version, repo = OBSCURA.repo } = {}) {
  return `https://github.com/${repo}/releases/download/v${version}/${file}`;
}

/** glibc version of this process as [major, minor], or null (not Linux / musl / unknown). */
export function glibcVersion() {
  try {
    const v = process.report?.getReport?.()?.header?.glibcVersionRuntime;
    if (!v) return null;
    const [maj, min] = String(v).split('.').map(Number);
    return [maj, min];
  } catch { return null; }
}

/** 'native' | 'docker' | null (cannot run here). */
export function pickMode({ platform = process.platform, arch = process.arch, glibc = glibcVersion(), hasDocker = false } = {}) {
  const asset = assetName(platform, arch);
  if (asset && platform === 'darwin') return 'native';
  if (asset && platform === 'linux' && glibc) {
    const [a, b] = glibc; const [ma, mb] = OBSCURA.minGlibc;
    if (a > ma || (a === ma && b >= mb)) return 'native';
  }
  return hasDocker ? 'docker' : null;
}

/** The sha256 for `file` from a SHA256SUMS text, or null. */
export function expectedSha(sumsText, file) {
  for (const line of String(sumsText).split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m && m[2] === file) return m[1];
  }
  return null;
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const LIMITS = '--memory 1536m --pids-limit 256 --security-opt no-new-privileges --cap-drop ALL';

/** Text of <home>/bin/obscura. */
export function wrapperScript({ mode, nativeBin, image = OBSCURA.image }) {
  const head = `#!/usr/bin/env bash
# obscura ${OBSCURA.version} — fast headless browser for agents (https://github.com/${OBSCURA.repo}). Installed by \`0to1 connect obscura\`.
#   obscura fetch <url> --dump text      read one page
#   obscura scrape <url> <url> …         many pages in parallel
#   obscura mcp                          MCP server (stdio) for agents
# Stealth stays off unless you pass --stealth (public pages only; never to get past a login, paywall,
# CAPTCHA, rate limit or a site's terms).
set -euo pipefail
`;
  if (mode === 'native') return `${head}exec "${nativeBin}" "$@"\n`;
  return `${head}# Native build cannot run here (needs glibc ≥ ${OBSCURA.minGlibc.join('.')}): official image, pinned by digest.
# OBSCURA_DOCKER_ARGS: extra docker run flags (used by obscura-private).
TTY=(); [ -t 0 ] && [ -t 1 ] && TTY=(-t)
read -r -a EXTRA <<< "\${OBSCURA_DOCKER_ARGS:-}"
exec docker run -i "\${TTY[@]}" --rm ${LIMITS} "\${EXTRA[@]}" "${image}" "$@"
`;
}

/** Text of <home>/bin/obscura-private (private mode's MCP server entry). */
export function privateWrapperScript({ mode, binDir }) {
  const head = `#!/usr/bin/env bash
# obscura for PRIVATE chats. Installed by \`0to1 connect obscura\`.
set -euo pipefail
`;
  if (mode === 'native') {
    return `${head}# Page traffic goes through private mode's egress guard (it blocks and logs Anthropic/Claude/telemetry hosts).
if [ "\${1:-}" = "mcp" ] && [ -n "\${HTTPS_PROXY:-}" ]; then shift; exec "${binDir}/obscura" mcp --proxy "$HTTPS_PROXY" "$@"; fi
exec "${binDir}/obscura" "$@"
`;
  }
  const blocks = PRIVATE_BLOCKED_HOSTS.map((h) => `--add-host ${h}:0.0.0.0`).join(' ');
  return `${head}# The container cannot reach the host's egress guard, so the hosts the guard blocks resolve to nowhere
# inside it (exact names only).
export OBSCURA_DOCKER_ARGS="${blocks}"
exec "${binDir}/obscura" "$@"
`;
}

export function installedMode(binDir) {
  try {
    const s = fs.readFileSync(path.join(binDir, 'obscura'), 'utf8');
    return s.includes('docker run') ? 'docker' : 'native';
  } catch { return null; }
}

/**
 * Install. deps (injectable for tests): fetch, sh(cmd,args)→{code,stdout,stderr}, hasDocker, platform, arch, glibc.
 * Returns { mode, version }. Throws with a plain-English message on any failure; never leaves a half wrapper.
 */
export async function install(ctx, deps = {}) {
  const fetchImpl = deps.fetch ?? fetch;
  const sh = deps.sh ?? ((c, a, o) => ctx.sh(c, a, o));
  const hasDocker = deps.hasDocker ?? (!!ctx.which('docker') && sh('docker', ['info'], { timeout: 15000 }).code === 0);
  const mode = pickMode({ platform: deps.platform, arch: deps.arch, glibc: deps.glibc === undefined ? glibcVersion() : deps.glibc, hasDocker });
  if (!mode) throw new Error('Obscura cannot run here: no native build for this system, and Docker is not available. Install Docker, then run: 0to1 connect obscura');
  const bin = ctx.paths.bin;
  fs.mkdirSync(bin, { recursive: true });
  let nativeBin = null;
  if (mode === 'native') {
    const file = assetName(deps.platform, deps.arch);
    const sumsRes = await fetchImpl(releaseUrl('SHA256SUMS'));
    if (!sumsRes.ok) throw new Error(`Could not download SHA256SUMS (HTTP ${sumsRes.status}).`);
    const want = expectedSha(await sumsRes.text(), file);
    if (!want) throw new Error(`SHA256SUMS has no line for ${file}.`);
    const res = await fetchImpl(releaseUrl(file));
    if (!res.ok) throw new Error(`Could not download ${file} (HTTP ${res.status}).`);
    const buf = Buffer.from(await res.arrayBuffer());
    const got = sha256(buf);
    if (got !== want) throw new Error(`Checksum mismatch for ${file}: expected ${want}, got ${got}. Nothing was installed.`);
    const dir = path.join(ctx.paths.root, 'tools', 'obscura', OBSCURA.version);
    fs.mkdirSync(dir, { recursive: true });
    const tgz = path.join(dir, file);
    fs.writeFileSync(tgz, buf);
    const r = sh('tar', ['-xzf', tgz, '-C', dir], { timeout: 120000 });
    if (r.code !== 0) throw new Error(`Could not unpack ${file}: ${r.stderr.trim()}`);
    fs.rmSync(tgz);
    nativeBin = path.join(dir, 'obscura');
    if (!fs.existsSync(nativeBin)) throw new Error('The archive has no obscura program.');
    fs.chmodSync(nativeBin, 0o755);
  } else {
    const r = sh('docker', ['pull', OBSCURA.image], { timeout: 600000 });
    if (r.code !== 0) throw new Error(`docker pull failed: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
  }
  const write = (name, text) => { const f = path.join(bin, name); const tmp = `${f}.tmp-${process.pid}`; fs.writeFileSync(tmp, text, { mode: 0o755 }); fs.renameSync(tmp, f); };
  write('obscura', wrapperScript({ mode, nativeBin }));
  write('obscura-private', privateWrapperScript({ mode, binDir: bin }));
  return { mode, version: OBSCURA.version };
}
