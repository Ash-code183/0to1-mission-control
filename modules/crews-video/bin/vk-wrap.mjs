#!/usr/bin/env node
// Runs the video crew's `vk` tool with the media keys from the Mission Control secret store.
// Only the four keys the crew uses are passed on. A key that is already in the environment wins.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../../../cli/lib/paths.mjs';
import { envFor } from '../../../cli/lib/secrets.mjs';
import { KEY_NAMES } from '../lib/crew.mjs';

const p = paths();
const vk = path.join(p.root, 'crews', 'video', 'skills', 'producing-brand-videos', 'scripts', 'vk');
if (!fs.existsSync(vk)) {
  console.error('The video crew is not installed. Run: 0to1 setup (turn on the video crew module)');
  process.exit(127);
}
const store = envFor(['models', 'tools'], p);
const env = { ...process.env };
for (const name of KEY_NAMES) if (!env[name] && store[name]) env[name] = store[name];
const child = spawn(vk, process.argv.slice(2), { stdio: 'inherit', env });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { try { child.kill(sig); } catch { /* gone */ } });
child.on('error', (err) => { console.error(err.message); process.exit(126); });
child.on('exit', (code, signal) => process.exit(signal ? 143 : code ?? 1));
