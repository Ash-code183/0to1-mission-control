#!/usr/bin/env node
// 0to1 — the Mission Control CLI.
// Order: built-in commands (cli/commands/*.mjs) → commands of enabled modules → the engine binary.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeCtx } from '../lib/ctx.mjs';
import { enabledModules, importModuleFile } from '../lib/manifest.mjs';
import { log, color } from '../lib/log.mjs';
import { readJson } from '../lib/fsutil.mjs';
import { nodeOk, installHint } from '../commands/lib/prereqs.mjs';
import { table } from '../commands/lib/args.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COMMANDS_DIR = path.join(HERE, '..', 'commands');
const HELP_FLAGS = new Set(['--help', '-h']);

function builtinNames() {
  return fs.readdirSync(COMMANDS_DIR).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
}

async function loadBuiltin(name) {
  const file = path.join(COMMANDS_DIR, `${name}.mjs`);
  if (!/^[a-z][a-z0-9-]*$/.test(name) || !fs.existsSync(file)) return null;
  return (await import(pathToFileURL(file).href)).default;
}

/** Commands from enabled modules. A broken module file gives a warning, not a crash. */
async function moduleCommands(ctx) {
  const out = [];
  let mods = [];
  try { mods = enabledModules(ctx.config, ctx.app); } catch (err) { log.warn(`modules: ${err.message}`); }
  for (const m of mods) for (const rel of m.commands ?? []) {
    try {
      const cmd = (await importModuleFile(m, rel)).default;
      if (cmd?.name && typeof cmd.run === 'function') out.push({ ...cmd, module: m.id });
    } catch (err) {
      log.warn(`module ${m.id}: cannot load ${rel}: ${err.message}`);
    }
  }
  return out;
}

function version(ctx) {
  return readJson(path.join(ctx.app, 'package.json'), {}).version || '0.0.0';
}

async function printHelp(ctx) {
  const rows = [];
  for (const n of builtinNames()) {
    const c = await loadBuiltin(n);
    if (c) rows.push([c.name, c.summary || '']);
  }
  rows.push(['help', 'Show this help'], ['version', 'Show the version']);
  console.log(`${color.bold('0to1 Mission Control')} ${version(ctx)}\n`);
  console.log('Usage: 0to1 <command> [options]\n');
  console.log('Commands:');
  console.log(table(rows.sort((a, b) => a[0].localeCompare(b[0])), { indent: '  ' }));
  const mods = await moduleCommands(ctx);
  if (mods.length) {
    console.log('\nModule commands:');
    console.log(table(mods.map((c) => [c.name, `${c.summary || ''} ${color.dim(`(${c.module})`)}`]), { indent: '  ' }));
  }
  console.log('\nRun "0to1 <command> --help" for the options of one command.');
  console.log('Any other command goes to the engine. Example: 0to1 task list');
}

function printUsage(cmd) {
  console.log(`${cmd.name}: ${cmd.summary || ''}\n`);
  console.log(`Usage: ${cmd.usage || `0to1 ${cmd.name}`}`);
  if (cmd.help) console.log(`\n${cmd.help}`);
}

export async function main(argv) {
  if (!nodeOk()) {
    log.err(`Node.js 22.13 or newer is needed. Found ${process.versions.node}.`);
    console.error(`  ${installHint('node')}`);
    return 1;
  }
  const ctx = makeCtx();
  const [name, ...rest] = argv;

  if (!name || name === 'help' || HELP_FLAGS.has(name)) {
    const topic = name === 'help' ? rest[0] : undefined;
    if (topic) {
      const cmd = (await loadBuiltin(topic)) ?? (await moduleCommands(ctx)).find((c) => c.name === topic);
      if (cmd) { printUsage(cmd); return 0; }
      return passthrough(ctx, [topic, '--help']);
    }
    await printHelp(ctx);
    return 0;
  }
  if (name === 'version' || name === '--version' || name === '-v') {
    console.log(version(ctx));
    return 0;
  }

  const cmd = (await loadBuiltin(name)) ?? (await moduleCommands(ctx)).find((c) => c.name === name);
  if (cmd) {
    if (HELP_FLAGS.has(rest[0])) { printUsage(cmd); return 0; }
    const code = await cmd.run(rest, ctx);
    return Number.isInteger(code) ? code : 0;
  }
  return passthrough(ctx, argv);
}

/** Hand an unknown command to the engine binary and return its exit code. */
function passthrough(ctx, argv) {
  if (!ctx.engine.binary()) {
    log.err(`Unknown command "${argv[0]}". The engine is not installed, so it cannot take this command.`);
    console.error('  Run: 0to1 setup    (or: 0to1 help)');
    return 127;
  }
  const r = ctx.engine.run(argv);
  if (r.signal) return 128 + (({ SIGINT: 2, SIGTERM: 15, SIGKILL: 9 })[r.signal] ?? 1);
  return r.status ?? 1;
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      log.err(err?.message || String(err));
      if (process.env.MC_DEBUG) console.error(err?.stack);
      process.exitCode = 1;
    },
  );
}
