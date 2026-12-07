// Test helpers: a throwaway app (copy of cli/ + fake modules), a throwaway HOME and MC_HOME,
// a fake `claude` and `tmux` on PATH and a fake engine binary. Nothing here touches the real home.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REAL_HOME = os.userInfo().homedir;
export const tmp = (prefix = 'mc-test-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
  if (mode) fs.chmodSync(file, mode);
};
const json = (file, obj) => write(file, JSON.stringify(obj, null, 2));

const FAKE_ENGINE = `#!/usr/bin/env node
// fake engine for tests: "start" serves /api/health; anything else echoes its arguments.
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === 'start') {
  const port = Number(args[args.indexOf('--port') + 1]);
  const bind = args[args.indexOf('--bind') + 1];
  const home = process.env.OCTOMUX_DATA_DIR; // engine-internal: the real engine's root variable
  fs.mkdirSync(path.join(home, 'runtime', '9.9.9', 'plugin', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(home, 'start-env.json'), JSON.stringify({ args, MC_HOME: process.env.MC_HOME, MC_APP: process.env.MC_APP, SKIP_HOME: process.env.MC_ENGINE_SKIP_HOME_INSTALL, ENGINE_URL: process.env.OCTOMUX_URL, /* engine-internal */ hasToken: !!process.env.CLAUDE_CODE_OAUTH_TOKEN, manifest: fs.existsSync(path.join(home, 'octomux.yml')) }));
  require('node:http').createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true })); }).listen(port, bind, () => console.log('fake engine up on ' + port));
  process.on('SIGTERM', () => process.exit(0));
} else if (args[0] === 'fail') {
  console.error('ENGINE-FAIL');
  process.exit(7);
} else {
  console.log('ENGINE:' + args.join(' ') + ':home=' + process.env.MC_HOME);
}
`;

const FAKE_CLAUDE = `#!/usr/bin/env node
// fake claude CLI for tests: records every call, keeps an MCP list in a file.
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_CLAUDE_DIR;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify(args) + '\\n');
const listFile = path.join(dir, 'mcp.list');
const list = () => (fs.existsSync(listFile) ? fs.readFileSync(listFile, 'utf8') : '');
if (args[0] === '--version') console.log('9.9.9 (Claude Code)');
else if (args[0] === 'auth') process.exit(process.env.FAKE_CLAUDE_LOGGED_IN === '1' ? 0 : 1);
else if (args[0] === 'mcp' && args[1] === 'list') process.stdout.write('Checking MCP server health...\\n\\n' + list());
else if (args[0] === 'mcp' && args[1] === 'add') {
  const name = args[4];
  fs.appendFileSync(listFile, name + ': ' + args.slice(args.indexOf('--') + 1).join(' ') + ' - ✓ Connected\\n');
} else if (args[0] === 'mcp' && args[1] === 'remove') {
  fs.writeFileSync(listFile, list().split('\\n').filter((l) => !l.startsWith(args[4] + ':')).join('\\n'));
}
`;

/** A fake module set that exercises every manifest feature. */
function writeFakeModules(app) {
  const mod = (id) => path.join(app, 'modules', id);
  json(path.join(mod('core'), 'module.json'), {
    id: 'core', title: 'Core', description: 'The dashboard.', default: true, required: true, order: 0,
    requires: { bins: [{ name: 'tmux' }, { name: 'git' }, { name: 'claude' }] },
    plugins: [
      { id: 'chat-keeper', path: 'plugins/chat-keeper', version: '1.0.0', grants: [] },
      { id: 'jobs', path: 'plugins/jobs', version: '1.2.0', grants: ['workflows.register', 'http.route'] },
      { id: 'ghost', path: 'plugins/ghost', version: '1.0.0', grants: [] },
    ],
  });
  write(path.join(mod('core'), 'plugins/chat-keeper/index.mjs'), 'export async function apply() {}\n');
  write(path.join(mod('core'), 'plugins/jobs/index.mjs'), 'export async function apply() {}\n');

  json(path.join(mod('crew'), 'module.json'), {
    id: 'crew', title: 'Crew', description: 'Agents and skills.', default: true, order: 10,
    requires: { modules: ['core'], secrets: [{ name: 'CREW_OPTIONAL_KEY', scope: 'tools', required: false, help: 'optional', url: 'https://example.com' }] },
    config: [{ key: 'laptop.host', label: 'Laptop host', required: false }, { key: 'crew.size', label: 'Crew size', required: false }],
    commands: ['cli.mjs'],
    claude: { agents: ['agents/*.md'], skills: ['skills/*'], rules: ['rules/*.md'] },
    roles: ['agents/designer.md'],
    services: [{ name: 'ticker', exec: ['node', 'svc.mjs'], cwd: '.', envScopes: ['tools'] }],
    setup: 'setup.mjs', doctor: 'doctor.mjs',
  });
  write(path.join(mod('crew'), 'agents/designer.md'), '# designer\n');
  write(path.join(mod('crew'), 'agents/reviewer.md'), '# reviewer\n');
  write(path.join(mod('crew'), 'skills/planning/SKILL.md'), '# planning\n');
  write(path.join(mod('crew'), 'rules/house.md'), '# house\n');
  write(path.join(mod('crew'), 'cli.mjs'), `export default { name: 'hello', summary: 'Say hello', usage: '0to1 hello [code]', async run(argv, ctx) { console.log('hello from ' + ctx.paths.root + ' ' + argv.join(',')); return Number(argv[0]) || 0; } };\n`);
  write(path.join(mod('crew'), 'setup.mjs'), `import fs from 'node:fs'; import path from 'node:path';\nexport async function setup(ctx) { const f = path.join(ctx.paths.state, 'crew-setup.count'); const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0; fs.writeFileSync(f, String(n + 1)); }\n`);
  write(path.join(mod('crew'), 'doctor.mjs'), `export async function doctor(ctx) { return [{ name: 'crew check', ok: true, detail: 'fine' }]; }\n`);
  write(path.join(mod('crew'), 'svc.mjs'), `import fs from 'node:fs'; import path from 'node:path';\nfs.writeFileSync(path.join(process.env.MC_HOME, 'state', 'ticker.json'), JSON.stringify({ key: process.env.CREW_OPTIONAL_KEY ?? null, core: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null, app: process.env.MC_APP }));\nconsole.log('ticker up');\nsetInterval(() => {}, 1000);\nprocess.on('SIGTERM', () => process.exit(0));\n`);

  json(path.join(mod('needy'), 'module.json'), {
    id: 'needy', title: 'Needy', description: 'Needs a token.', default: true, order: 30,
    requires: { secrets: [{ name: 'NEEDY_TOKEN', scope: 'tools', required: true, help: 'Make one', url: 'https://example.com/token' }] },
  });
  json(path.join(mod('leaner'), 'module.json'), {
    id: 'leaner', title: 'Leaner', description: 'Needs Needy.', default: true, order: 31, requires: { modules: ['needy'] },
  });
  json(path.join(mod('extra'), 'module.json'), { id: 'extra', title: 'Extra', description: 'Off by default.', default: false, order: 40 });
}

/**
 * Build a sandbox. → { app, home, userHome, cli, engine, fakeBin, claudeDir, env, run(args, opts), calls() }
 * opts.modules: 'fake' (default) | 'none'; opts.tools: also copy the real tools module.
 */
export function sandbox({ modules = 'fake', tools = false } = {}) {
  const root = tmp();
  const app = path.join(root, 'app');
  const home = path.join(root, 'mc-home');
  const userHome = path.join(root, 'user-home');
  const fakeBin = path.join(root, 'fakebin');
  const claudeState = path.join(root, 'fake-claude');
  for (const d of [app, userHome, fakeBin, claudeState]) fs.mkdirSync(d, { recursive: true });
  fs.cpSync(path.join(REPO, 'cli'), path.join(app, 'cli'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'package.json'), path.join(app, 'package.json'));
  if (modules === 'fake') writeFakeModules(app);
  if (tools) fs.cpSync(path.join(REPO, 'modules', 'tools'), path.join(app, 'modules', 'tools'), { recursive: true });
  const engine = path.join(root, 'fake-engine');
  write(engine, FAKE_ENGINE, 0o755);
  write(path.join(fakeBin, 'claude'), FAKE_CLAUDE, 0o755);
  write(path.join(fakeBin, 'tmux'), '#!/bin/sh\necho "tmux 3.4"\n', 0o755);
  // Never ask the real Tailscale of the machine running the tests: "not connected" unless a test sets FAKE_TAILSCALE_UP=1.
  write(path.join(fakeBin, 'tailscale'), '#!/bin/sh\nif [ "$FAKE_TAILSCALE_UP" = 1 ]; then echo "TS-ADDR test-host linux -"; exit 0; fi\necho "Tailscale is stopped." >&2; exit 1\n', 0o755);
  const cli = path.join(app, 'cli', 'bin', '0to1.mjs');
  const env = {
    PATH: `${fakeBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: userHome,
    MC_HOME: home,
    NO_COLOR: '1',
    MC_NO_OPEN: '1',
    MC_MACHINE: 'server',
    FAKE_CLAUDE_DIR: claudeState,
    TZ: 'UTC',
  };
  const run = (args, { env: extra = {}, input } = {}) => {
    const r = spawnSync(process.execPath, [cli, ...args], { env: { ...env, ...extra }, input: input ?? '', encoding: 'utf8', timeout: 90000 });
    return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
  };
  const calls = () => {
    const f = path.join(claudeState, 'calls.log');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  return { root, app, home, userHome, cli, engine, fakeBin, claudeState, env, run, calls };
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

/** Names + sizes + mtimes under a folder: proof that a test left it alone. */
export function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    let names = [];
    try { names = fs.readdirSync(d); } catch { return; }
    for (const n of names.sort()) {
      const f = path.join(d, n);
      const st = fs.lstatSync(f);
      out.push(`${path.relative(dir, f)}|${st.size}|${st.mtimeMs}`);
      if (st.isDirectory()) walk(f);
    }
  };
  walk(dir);
  return out.join('\n');
}

export { spawn };
