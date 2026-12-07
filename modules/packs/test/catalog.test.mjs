import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG, DROPPED, GROUPS, byId, grouped, recommendedIds, sourceText } from '../lib/catalog.mjs';
import { OPTIONAL_SERVERS, SERVERS, optionalAddArgs, eligible } from '../../tools/servers.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SPDX = /^(MIT|Apache-2\.0|BSD-[23]-Clause|ISC|MPL-2\.0|LicenseRef-[A-Za-z0-9.-]+)$/;

test('catalog: every pack has the fields a user needs, a licence and a known group', () => {
  const ids = new Set();
  const groups = new Set(GROUPS.map((g) => g.id));
  for (const p of CATALOG) {
    assert.match(p.id, /^[a-z][a-z0-9-]*$/, p.id);
    assert.ok(!ids.has(p.id), `duplicate id ${p.id}`);
    ids.add(p.id);
    for (const k of ['title', 'gives', 'when', 'license', 'size', 'homepage']) assert.ok(typeof p[k] === 'string' && p[k].length > 2, `${p.id}.${k}`);
    assert.match(p.license, SPDX, `${p.id}: licence "${p.license}"`);
    assert.ok(['plugin', 'git', 'mcp'].includes(p.type), `${p.id}.type`);
    assert.ok(groups.has(p.group), `${p.id}.group`);
    assert.equal(typeof p.recommended, 'boolean');
    assert.equal(typeof p.private, 'boolean');
    assert.ok(p.gives.split(' ').length <= 30, `${p.id}: "gives" is one short line`);
    assert.ok(sourceText(p).length > 5);
  }
  assert.equal(grouped().reduce((n, g) => n + g.packs.length, 0), CATALOG.length);
});

test('catalog: git packs are pinned to a tag or commit with the full commit sha, over https', () => {
  const git = CATALOG.filter((p) => p.type === 'git');
  assert.ok(git.length >= 5);
  for (const p of git) {
    assert.match(p.source.url, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\.git$/, p.id);
    assert.match(p.source.sha, /^[0-9a-f]{40}$/, `${p.id}: sha`);
    assert.ok(p.source.ref && !['main', 'master', 'HEAD', 'latest'].includes(p.source.ref), `${p.id}: ref is not a branch`);
    assert.ok(p.links && (p.links.skills?.length || p.links.agents?.length), `${p.id}: links`);
    for (const s of p.source.sparse ?? []) assert.ok(!s.startsWith('/') && !s.includes('..'));
  }
});

test('catalog: plugin packs name a marketplace, its repository and the plugin; they are never private', () => {
  const plugins = CATALOG.filter((p) => p.type === 'plugin');
  for (const p of plugins) {
    assert.match(p.source.marketplace, /^[a-z0-9-]+$/);
    assert.match(p.source.repo, /^[\w.-]+\/[\w.-]+$/);
    assert.match(p.source.plugin, /^[a-z0-9-]+$/);
    assert.equal(p.private, false);
  }
  assert.deepEqual(plugins.filter((p) => p.source.marketplace === 'claude-plugins-official').map((p) => p.id).sort(),
    ['claude-md-management', 'code-review', 'commit-commands', 'frontend-design', 'superpowers']);
  assert.equal(byId('agent-skills').source.repo, 'addyosmani/agent-skills');
});

test('catalog: the recommended set is three plugins; MCP servers and excluded packs are never in it', () => {
  assert.deepEqual(recommendedIds().sort(), ['code-review', 'frontend-design', 'superpowers']);
  for (const p of CATALOG.filter((x) => x.type === 'mcp')) assert.equal(p.recommended, false);
  for (const p of CATALOG) assert.doesNotMatch(p.id, /gmgn|whatsapp|wallet|swap|trade/, 'trading and WhatsApp packs are excluded on purpose');
  assert.ok(DROPPED.every((d) => d.reason && !byId(d.id)));
});

test('optional MCP servers: opt-in only, not in the default list, pinned or hosted', () => {
  assert.deepEqual(SERVERS.map((s) => s.name), ['tavily', 'exa', 'context7', 'playwright', 'obscura'], 'the default list is unchanged');
  assert.ok(!eligible(() => true).some((s) => OPTIONAL_SERVERS.some((x) => x.name === s.name)));
  for (const s of OPTIONAL_SERVERS) { assert.equal(s.optIn, true); assert.equal(s.private, false); }
  for (const p of CATALOG.filter((x) => x.type === 'mcp')) assert.ok(OPTIONAL_SERVERS.some((s) => s.name === p.source.server), p.id);
  const [rea, gecko] = OPTIONAL_SERVERS;
  assert.deepEqual(optionalAddArgs(rea), ['mcp', 'add', '--scope', 'user', 'rea', '--', 'npx', '-y', 'rea-agents@7.0.0', 'mcp']);
  assert.match(rea.pkg, /@\d+\.\d+\.\d+$/, 'pinned version');
  assert.deepEqual(optionalAddArgs(gecko), ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'coingecko', 'https://mcp.api.coingecko.com/mcp']);
});

test('docs and notices name every pack', () => {
  const doc = fs.readFileSync(path.join(REPO, 'docs', 'SKILL-PACKS.md'), 'utf8');
  const notices = fs.readFileSync(path.join(REPO, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  for (const p of CATALOG) {
    assert.ok(doc.includes(`\`${p.id}\``), `docs/SKILL-PACKS.md lists ${p.id}`);
    const repo = p.type === 'git' ? p.source.url.replace(/\.git$/, '') : p.homepage;
    assert.ok(notices.includes(repo), `THIRD_PARTY_NOTICES.md names ${repo}`);
  }
});
