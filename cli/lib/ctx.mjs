// The context object every command and module hook receives.
import { spawnSync } from 'node:child_process';
import { paths, APP_DIR } from './paths.mjs';
import { loadConfig, saveConfig, getKey, setKey } from './config.mjs';
import * as secrets from './secrets.mjs';
import { ask, confirm, isInteractive } from './prompt.mjs';
import { log, color } from './log.mjs';
import * as engine from './engine.mjs';

export function makeCtx({ home } = {}) {
  const p = paths(home);
  let cfg = loadConfig(p);
  return {
    app: APP_DIR,
    paths: p,
    platform: process.platform,          // 'linux' | 'darwin'
    get config() { return cfg; },
    get: (k) => getKey(cfg, k),
    set: (k, v) => { setKey(cfg, k, v); saveConfig(cfg, p); },
    reloadConfig: () => (cfg = loadConfig(p)),
    secrets: {
      set: (scope, name, value) => secrets.setSecret(scope, name, value, p),
      get: (name) => secrets.getSecret(name, p),
      has: (name) => secrets.hasSecret(name, p),
      list: () => secrets.listSecrets(p),
      remove: (name) => secrets.removeSecret(name, p),
      envFor: (scopes) => secrets.envFor(scopes, p),
      file: (scope) => secrets.scopeFile(scope, p),
      mask: secrets.mask,
    },
    ask, confirm, isInteractive, log, color,
    engine: {
      binary: () => engine.engineBinary(p),
      env: () => engine.engineEnv(p, cfg),
      url: () => engine.engineUrl(cfg),
      run: (args, o) => engine.runEngine(args, { p, ...o }),
      get: (route, o) => engine.engineGet(route, { cfg, ...o }),
    },
    /** run a command, return {code, stdout, stderr}; never throws on non-zero */
    sh(cmd, args = [], opts = {}) {
      const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
      return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error?.message || '') };
    },
    which(bin) {
      const r = spawnSync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' });
      return r.status === 0 ? r.stdout.trim() : null;
    },
  };
}
