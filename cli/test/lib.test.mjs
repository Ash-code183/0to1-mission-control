import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths } from '../lib/paths.mjs';
import { loadConfig, saveConfig, getKey, setKey, parseValue } from '../lib/config.mjs';
import { setSecret, getSecret, listSecrets, removeSecret, envFor, parseEnv, mask } from '../lib/secrets.mjs';
import { validateManifest, declaredSecrets } from '../lib/manifest.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mc-test-'));

test('config: defaults, set, persist', () => {
  const p = paths(tmp());
  const cfg = loadConfig(p);
  assert.equal(cfg.server.bind, '127.0.0.1');
  setKey(cfg, 'server.port', parseValue('7801'));
  setKey(cfg, 'laptop.host', 'my-laptop');
  saveConfig(cfg, p);
  const again = loadConfig(p);
  assert.equal(getKey(again, 'server.port'), 7801);
  assert.equal(again.laptop.host, 'my-laptop');
  assert.equal(again.ops.diskAlertPct, 85); // defaults still merged in
});

test('secrets: 0600 files, one scope per name, names-only listing', async () => {
  // guard: tests must never write to the real default home
  delete process.env.MC_HOME;
  const p = paths(tmp());
  setSecret('tools', 'TAVILY_API_KEY', 'tvly-abc 123', p);
  assert.equal(getSecret('TAVILY_API_KEY', p), 'tvly-abc 123');
  setSecret('tools', 'TAVILY_API_KEY', `o'neil$x "q" \\ \`b\``, p);
  assert.equal(getSecret('TAVILY_API_KEY', p), `o'neil$x "q" \\ \`b\``);
  // bash `source` reads the same value back
  const { execFileSync } = await import('node:child_process');
  const viaBash = execFileSync('bash', ['-c', `set -a; . "${path.join(p.secretsDir, 'tools.env')}"; printf %s "$TAVILY_API_KEY"`], { encoding: 'utf8' });
  assert.equal(viaBash, `o'neil$x "q" \\ \`b\``);
  setSecret('tools', 'TAVILY_API_KEY', "o'neil$x", p);
  setSecret('core', 'CLAUDE_CODE_OAUTH_TOKEN', 'sk-ant-xyz', p);
  assert.equal(getSecret('TAVILY_API_KEY', p), "o'neil$x");
  const st = fs.statSync(path.join(p.secretsDir, 'tools.env'));
  assert.equal(st.mode & 0o777, 0o600);
  assert.equal(fs.statSync(p.secretsDir).mode & 0o777, 0o700);
  setSecret('models', 'TAVILY_API_KEY', 'moved', p); // moves scope
  assert.deepEqual(listSecrets(p).filter((s) => s.name === 'TAVILY_API_KEY'), [{ name: 'TAVILY_API_KEY', scope: 'models' }]);
  assert.equal(envFor(['core'], p).CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-xyz');
  assert.ok(removeSecret('TAVILY_API_KEY', p));
  assert.equal(getSecret('TAVILY_API_KEY', p), undefined);
  assert.throws(() => setSecret('core', 'bad-name', 'x', p));
  assert.throws(() => setSecret('nope', 'OK_NAME', 'x', p));
  assert.equal(mask('abcdefghijkl'), '****ijkl');
});

test('parseEnv handles quotes, export, comments', () => {
  assert.deepEqual(parseEnv("# c\nexport A=1\nB='x y'\nC=\"z\"\n"), { A: '1', B: 'x y', C: 'z' });
});

test('manifest validation + secret dedupe', () => {
  assert.throws(() => validateManifest({ id: 'Bad', title: 't', description: 'd' }));
  const a = validateManifest({ id: 'a', title: 'A', description: 'd', requires: { secrets: [{ name: 'K_ONE', scope: 'tools' }] } });
  const b = validateManifest({ id: 'b', title: 'B', description: 'd', requires: { secrets: [{ name: 'K_ONE', scope: 'tools', required: true }] } });
  const s = declaredSecrets([a, b]);
  assert.equal(s.length, 1);
  assert.equal(s[0].required, true);
  assert.equal(s[0].module, 'a,b');
});
