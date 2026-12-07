// Test helpers: a throwaway HOME and MC_HOME, and fake `claude` and `git` programs that record
// their arguments. No network, no real clone, no real plugin install.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeCtx } from '../../../cli/lib/ctx.mjs';

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const dir = process.env.FAKE_DIR; const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'claude.log'), JSON.stringify(args) + '\\n');
const file = (n) => path.join(dir, n);
const read = (n) => (fs.existsSync(file(n)) ? JSON.parse(fs.readFileSync(file(n), 'utf8')) : []);
if (process.env.FAKE_CLAUDE_FAIL && args.join(' ').includes(process.env.FAKE_CLAUDE_FAIL)) { console.error('fake failure'); process.exit(1); }
if (args[0] === 'plugin' && args[1] === 'list') console.log(JSON.stringify(read('plugins.json')));
else if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'list') console.log(JSON.stringify(read('markets.json')));
else if (args[0] === 'plugin' && args[1] === 'install') fs.writeFileSync(file('plugins.json'), JSON.stringify([...read('plugins.json'), { id: args[2] }]));
`;

const FAKE_GIT = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const dir = process.env.FAKE_DIR; const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'git.log'), JSON.stringify(args) + '\\n');
if (process.env.FAKE_GIT_FAIL && args.includes(process.env.FAKE_GIT_FAIL)) { console.error('fatal: fake failure'); process.exit(128); }
const fixture = path.join(dir, 'fixture');
if (args.includes('clone') || args.includes('init')) {
  const dest = args[args.length - 1];
  fs.cpSync(fixture, dest, { recursive: true, verbatimSymlinks: true });
} else if (args.includes('rev-parse')) console.log(fs.readFileSync(path.join(dir, 'sha'), 'utf8').trim());
`;

export function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-packs-')));
  const userHome = path.join(root, 'user');
  const home = path.join(root, 'mc');
  const fake = path.join(root, 'fake');
  const bin = path.join(root, 'bin');
  for (const d of [userHome, home, fake, bin, path.join(fake, 'fixture')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), FAKE_CLAUDE, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'git'), FAKE_GIT, { mode: 0o755 });
  const old = { HOME: process.env.HOME, MC_HOME: process.env.MC_HOME, PATH: process.env.PATH, FAKE_DIR: process.env.FAKE_DIR, MC_NONINTERACTIVE: process.env.MC_NONINTERACTIVE };
  Object.assign(process.env, { HOME: userHome, MC_HOME: home, PATH: `${bin}${path.delimiter}${old.PATH}`, FAKE_DIR: fake, MC_NONINTERACTIVE: '1' });
  const log = (name) => {
    const f = path.join(fake, `${name}.log`);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  const sb = {
    root, userHome, home, fake,
    ctx: makeCtx({ home }),
    claude: path.join(userHome, '.claude'),
    claudeCalls: () => log('claude'),
    gitCalls: () => log('git'),
    clearLogs() { for (const n of ['claude', 'git']) fs.rmSync(path.join(fake, `${n}.log`), { force: true }); },
    /** What the fake git "downloads": { 'skills/a/SKILL.md': 'text', … } and the commit it reports. */
    fixture(files, sha) {
      fs.rmSync(path.join(fake, 'fixture'), { recursive: true, force: true });
      for (const [rel, text] of Object.entries(files)) {
        const f = path.join(fake, 'fixture', rel);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, text);
      }
      fs.writeFileSync(path.join(fake, 'sha'), sha);
    },
    restore() { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } },
  };
  // quiet logs in the tests
  sb.ctx.log = { info() {}, ok() {}, warn() {}, err() {}, step() {}, dim() {} };
  return sb;
}

export const skill = (name, extra = '') => `---\nname: ${name}\ndescription: test skill\n${extra}---\n\n# ${name}\n`;
