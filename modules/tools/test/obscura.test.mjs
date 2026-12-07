import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assetName, pickMode, expectedSha, sha256, wrapperScript, privateWrapperScript, install, OBSCURA, PRIVATE_BLOCKED_HOSTS } from '../lib/obscura.mjs';
import { makeCtx } from '../../../cli/lib/ctx.mjs';

test('asset names and run mode (glibc >= 2.35 native, else docker, else none)', () => {
  assert.equal(assetName('linux', 'arm64'), 'obscura-aarch64-linux.tar.gz');
  assert.equal(assetName('darwin', 'x64'), 'obscura-x86_64-macos.tar.gz');
  assert.equal(assetName('win32', 'x64'), null);
  assert.equal(pickMode({ platform: 'linux', arch: 'arm64', glibc: [2, 36] }), 'native');
  assert.equal(pickMode({ platform: 'linux', arch: 'arm64', glibc: [2, 34], hasDocker: true }), 'docker', 'e.g. Amazon Linux 2023');
  assert.equal(pickMode({ platform: 'linux', arch: 'arm64', glibc: [2, 34], hasDocker: false }), null);
  assert.equal(pickMode({ platform: 'linux', arch: 'x64', glibc: null, hasDocker: true }), 'docker', 'musl');
  assert.equal(pickMode({ platform: 'darwin', arch: 'arm64' }), 'native');
});

test('checksum lookup', () => {
  const sums = `${'a'.repeat(64)}  obscura-aarch64-linux.tar.gz\n${'b'.repeat(64)} *obscura-x86_64-linux.tar.gz\n`;
  assert.equal(expectedSha(sums, 'obscura-aarch64-linux.tar.gz'), 'a'.repeat(64));
  assert.equal(expectedSha(sums, 'obscura-x86_64-linux.tar.gz'), 'b'.repeat(64));
  assert.equal(expectedSha(sums, 'nope.tar.gz'), null);
});

test('wrappers: docker pins the digest with limits; private blocks hosts (docker) or uses the guard proxy (native); stealth never on', () => {
  const d = wrapperScript({ mode: 'docker' });
  assert.ok(d.includes(OBSCURA.image) && /@sha256:[0-9a-f]{64}/.test(d));
  assert.match(d, /--memory 1536m --pids-limit 256/);
  assert.match(d, /--cap-drop ALL/);
  const pd = privateWrapperScript({ mode: 'docker', binDir: '/h/bin' });
  for (const h of ['claude.ai', 'api.anthropic.com', 'statsig.com']) assert.ok(pd.includes(`--add-host ${h}:0.0.0.0`));
  assert.equal(PRIVATE_BLOCKED_HOSTS.length > 10, true);
  const pn = privateWrapperScript({ mode: 'native', binDir: '/h/bin' });
  assert.match(pn, /mcp --proxy "\$HTTPS_PROXY"/);
  for (const t of [d, pd, pn, wrapperScript({ mode: 'native', nativeBin: '/x/obscura' })]) assert.doesNotMatch(t.replace(/^#.*$/gm, ''), /--stealth/);
});

test('install (native): verifies the checksum before anything is installed', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-obs-'));
  const ctx = makeCtx({ home });
  const good = Buffer.from('fake archive');
  const file = 'obscura-aarch64-linux.tar.gz';
  const fetchFake = (sha) => async (url) => url.endsWith('SHA256SUMS')
    ? { ok: true, text: async () => `${sha}  ${file}\n` }
    : { ok: true, arrayBuffer: async () => good };
  await assert.rejects(install(ctx, { fetch: fetchFake('0'.repeat(64)), platform: 'linux', arch: 'arm64', glibc: [2, 36], hasDocker: false, sh: () => ({ code: 0, stdout: '', stderr: '' }) }), /Checksum mismatch/);
  assert.equal(fs.existsSync(path.join(ctx.paths.bin, 'obscura')), false, 'nothing installed on a bad checksum');
  const sh = (cmd, args) => { // fake tar: create the program
    if (cmd === 'tar') { const dir = args[args.indexOf('-C') + 1]; fs.writeFileSync(path.join(dir, 'obscura'), '#!/bin/sh\necho ok\n'); }
    return { code: 0, stdout: '', stderr: '' };
  };
  const r = await install(ctx, { fetch: fetchFake(sha256(good)), platform: 'linux', arch: 'arm64', glibc: [2, 36], hasDocker: false, sh });
  assert.equal(r.mode, 'native');
  assert.match(fs.readFileSync(path.join(ctx.paths.bin, 'obscura'), 'utf8'), new RegExp(`tools/obscura/${OBSCURA.version}/obscura`));
  assert.ok(fs.existsSync(path.join(ctx.paths.bin, 'obscura-private')));
});

test('install: no native build and no docker → a clear error', async () => {
  const ctx = makeCtx({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'mc-obs-')) });
  await assert.rejects(install(ctx, { platform: 'linux', arch: 'arm64', glibc: [2, 34], hasDocker: false }), /Install Docker/);
});
