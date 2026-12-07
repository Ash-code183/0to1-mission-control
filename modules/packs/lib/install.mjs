// Install, remove and update skill packs. Nothing is vendored: a pack comes from its own source.
//
//   plugin  `claude plugin marketplace add <owner/repo>` then `claude plugin install <plugin>@<marketplace>`
//   git     shallow clone at a pinned tag (or one commit) into <home>/packs/<id>/, compare the commit
//           with the pinned one, then link its skills and agents into ~/.claude/{skills,agents}
//   mcp     `claude mcp add …` for one optional server of the tools module
//
// Link rules (the same as the core linker): never replace a real file or folder; never replace a
// link that points outside <home>/packs; a name that another pack already links stays with that pack.
// Everything we made is recorded in <home>/state/packs.json, so remove and update touch only that.
// No script from a pack is ever run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureDir, readJson, writeJson } from '../../../cli/lib/fsutil.mjs';
import { CATALOG, byId } from './catalog.mjs';

export const stateFile = (p) => path.join(p.state, 'packs.json');
export const packsRoot = (p) => path.join(p.root, 'packs');
export const packDir = (p, id) => path.join(packsRoot(p), id);
export const claudeRoot = () => path.join(os.homedir(), '.claude');

export function loadState(p) {
  const s = readJson(stateFile(p), {});
  return { done: !!s.done, packs: s.packs ?? {} };
}
export const saveState = (p, state) => writeJson(stateFile(p), state);

/** Mark the setup step as decided, also when no pack was chosen. */
export function markDone(p) {
  const s = loadState(p);
  if (!s.done) saveState(p, { ...s, done: true });
}

export function isInside(file, dir) {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// ── which pack ────────────────────────────────────────────────────────────────
/** A pack by id: the catalog entry, or an installed git pack that is not in the catalog (the user's own, kept in the record). */
export function findPack(p, id) {
  const known = byId(id);
  if (known) return known;
  const rec = loadState(p).packs[id];
  return rec?.type === 'git' && rec.source ? { id, title: rec.title || id, type: 'git', custom: true, private: true, source: rec.source, links: rec.linkSpec, license: 'unknown', gives: 'A pack you added from a git repository.', when: '' } : null;
}

/** Ids → packs. Throws on the first id that is neither in the catalog nor one of the user's own packs. */
export function resolvePacks(p, ids) {
  const unknown = ids.filter((id) => !findPack(p, id));
  if (unknown.length) throw new Error(`unknown pack${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. See the list: 0to1 packs list`);
  return [...new Set(ids)].map((id) => findPack(p, id));
}

// ── plugin packs ──────────────────────────────────────────────────────────────
/** The `claude` argument lists for a plugin pack (pure). */
export function pluginArgs(pack) {
  const { marketplace, repo, plugin } = pack.source;
  const full = `${plugin}@${marketplace}`;
  return {
    marketplaceAdd: ['plugin', 'marketplace', 'add', repo],
    install: ['plugin', 'install', full, '--scope', 'user'],
    marketplaceUpdate: ['plugin', 'marketplace', 'update', marketplace],
    update: ['plugin', 'update', full, '--scope', 'user'],
    uninstall: ['plugin', 'uninstall', full, '--scope', 'user'],
  };
}

const firstLine = (r) => (r.stderr || r.stdout || '').trim().split('\n').filter(Boolean).pop() || `exit ${r.code}`;
const jsonOut = (r) => { try { return r.code === 0 ? JSON.parse(r.stdout) : null; } catch { return null; } };

function installPlugin(ctx, pack) {
  if (!ctx.which('claude')) throw new Error('The claude command is not installed. Install Claude Code, then run this again.');
  const a = pluginArgs(pack);
  const full = `${pack.source.plugin}@${pack.source.marketplace}`;
  const have = jsonOut(ctx.sh('claude', ['plugin', 'list', '--json'], { timeout: 60000 }));
  if (Array.isArray(have) && have.some((x) => x.id === full)) return { preexisting: true, detail: 'this plugin was already installed; left as it is' };
  const markets = jsonOut(ctx.sh('claude', ['plugin', 'marketplace', 'list', '--json'], { timeout: 60000 }));
  const hadMarket = Array.isArray(markets) && markets.some((m) => m.name === pack.source.marketplace);
  if (!hadMarket) {
    const r = ctx.sh('claude', a.marketplaceAdd, { timeout: 300000 });
    if (r.code !== 0) throw new Error(`Could not add the marketplace ${pack.source.repo}: ${firstLine(r)}`);
  }
  const r = ctx.sh('claude', a.install, { timeout: 300000 });
  if (r.code !== 0) throw new Error(`Could not install the plugin ${full}: ${firstLine(r)}`);
  return { preexisting: false, addedMarketplace: !hadMarket, detail: `plugin ${full}` };
}

// ── git packs ─────────────────────────────────────────────────────────────────
const SHA = /^[0-9a-f]{40}$/;

/** '' when the URL is acceptable, else the reason. Only https and ssh; nothing that git reads as an option or a helper. */
export function gitUrlProblem(url) {
  const u = String(url ?? '');
  if (!u) return 'give the repository URL';
  if (/\s/.test(u) || u.startsWith('-') || u.includes('::')) return 'this is not a repository URL';
  if (/^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._~\/-]+$/.test(u)) return '';
  if (/^(ssh:\/\/)?git@[A-Za-z0-9.-]+[:\/][A-Za-z0-9._~\/-]+$/.test(u)) return '';
  return 'use an https:// URL (or git@host:owner/repo for a private repository)';
}

export function gitRefProblem(ref) {
  const r = String(ref ?? '');
  if (!r) return 'give a tag or a commit with --ref, so the pack stays at one version';
  if (r.startsWith('-') || r.includes('..') || !/^[A-Za-z0-9._\/@+-]{1,200}$/.test(r)) return 'this is not a tag or commit name';
  return '';
}

/** A pack id from a repository URL: ".../Owner/My_Skills.git" → "my-skills". */
export function idFromUrl(url) {
  const name = String(url).replace(/\.git$/, '').split(/[\/:]/).filter(Boolean).pop() ?? '';
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return /^[a-z]/.test(id) ? id : `pack-${id}`.replace(/-$/, '');
}

/** A pack entry for the user's own repository. Throws with a clear reason when something is off. */
export function customPack({ url, ref, id }) {
  const bad = gitUrlProblem(url) || gitRefProblem(ref);
  if (bad) throw new Error(bad);
  const pid = id || idFromUrl(url);
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(pid)) throw new Error(`"${pid}" is not a pack id. Use small letters, digits and "-". Set one with --id.`);
  if (byId(pid)) throw new Error(`"${pid}" is the id of a catalog pack. Choose another id with --id.`);
  return { id: pid, title: pid, type: 'git', custom: true, private: true, license: 'unknown', gives: 'A pack you added from a git repository.', when: '', source: { url, ref, sha: SHA.test(ref) ? ref : undefined } };
}

/** The git commands that fetch a pack into `dest`, as argument lists (pure). */
export function gitSteps(source, dest) {
  const base = ['-c', 'protocol.ext.allow=never', '-c', 'advice.detachedHead=false'];
  const sparse = source.sparse?.length ? ['--filter=blob:none', '--sparse'] : [];
  const steps = [];
  if (SHA.test(source.ref)) {
    steps.push([...base, 'init', '-q', dest]);
    steps.push([...base, '-C', dest, 'remote', 'add', 'origin', source.url]);
    if (sparse.length) steps.push([...base, '-C', dest, 'sparse-checkout', 'set', ...source.sparse]);
    steps.push([...base, '-C', dest, 'fetch', '-q', '--depth', '1', ...(sparse.length ? ['--filter=blob:none'] : []), 'origin', source.ref]);
    steps.push([...base, '-C', dest, 'checkout', '-q', '--detach', 'FETCH_HEAD']);
  } else {
    steps.push([...base, 'clone', '-q', '--depth', '1', '--single-branch', ...sparse, '--branch', source.ref, '--', source.url, dest]);
    if (sparse.length) steps.push([...base, '-C', dest, 'sparse-checkout', 'set', ...source.sparse]);
  }
  return steps;
}

function rmTree(p, dir) {
  if (!isInside(dir, packsRoot(p))) throw new Error(`refusing to delete ${dir}: it is outside ${packsRoot(p)}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Clone into a temp folder, check the commit, then move it into place. → the commit sha */
function fetchGit(ctx, pack) {
  if (!ctx.which('git')) throw new Error('The git command is not installed.');
  const p = ctx.paths;
  const bad = gitUrlProblem(pack.source.url) || gitRefProblem(pack.source.ref);
  if (bad) throw new Error(bad);
  ensureDir(packsRoot(p));
  const dest = packDir(p, pack.id);
  const tmp = path.join(packsRoot(p), `.tmp-${pack.id}-${process.pid}`);
  rmTree(p, tmp);
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  try {
    for (const args of gitSteps(pack.source, tmp)) {
      const r = ctx.sh('git', args, { timeout: 600000, env });
      if (r.code !== 0) throw new Error(`git ${args.find((x) => ['clone', 'fetch', 'checkout', 'init', 'remote', 'sparse-checkout'].includes(x))} failed: ${firstLine(r)}`);
    }
    const head = ctx.sh('git', ['-C', tmp, 'rev-parse', 'HEAD'], { env });
    const sha = head.stdout.trim();
    if (head.code !== 0 || !SHA.test(sha)) throw new Error(`could not read the commit of the download: ${firstLine(head)}`);
    if (pack.source.sha && sha !== pack.source.sha) {
      throw new Error(`The download is not the version we checked. Expected commit ${pack.source.sha.slice(0, 12)}, got ${sha.slice(0, 12)}. The tag "${pack.source.ref}" was moved. Nothing was installed.`);
    }
    if (fs.existsSync(dest)) {
      const old = path.join(packsRoot(p), `.old-${pack.id}-${process.pid}`);
      rmTree(p, old);
      fs.renameSync(dest, old);
      fs.renameSync(tmp, dest);
      rmTree(p, old);
    } else fs.renameSync(tmp, dest);
    return sha;
  } catch (err) {
    rmTree(p, tmp);
    throw err;
  }
}

// ── links ─────────────────────────────────────────────────────────────────────
function expand(dir, pattern) {
  let found = [dir];
  for (const part of pattern.split('/').filter((x) => x && x !== '.')) {
    const next = [];
    const re = part.includes('*') ? new RegExp('^' + part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$') : null;
    for (const base of found) {
      if (!re) { const f = path.join(base, part); if (fs.existsSync(f)) next.push(f); continue; }
      let names = [];
      try { names = fs.readdirSync(base); } catch { /* not a folder */ }
      for (const n of names.sort()) if (!n.startsWith('.') && re.test(n)) next.push(path.join(base, n));
    }
    found = next;
  }
  return found;
}

/** The `name:` of a skill from its SKILL.md front matter, when it is a safe file name. */
function skillName(dir) {
  try {
    const head = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').split(/^---\s*$/m)[1] ?? '';
    const m = /^name:\s*["']?([A-Za-z0-9][A-Za-z0-9._-]{0,63})["']?\s*$/m.exec(head);
    return m ? m[1] : null;
  } catch { return null; }
}

/** What a repository without a catalog entry ships: skills/*, .claude/skills/*, a skill at the root, agents/*.md. */
export function detectLinks(dir) {
  const spec = { skills: ['skills/*', '.claude/skills/*'], agents: ['agents/*.md'] };
  if (fs.existsSync(path.join(dir, 'SKILL.md'))) spec.skills.push({ path: '.', as: skillName(dir) || path.basename(dir) });
  return spec;
}

/** What to link for a pack whose files are in `dir`: [{kind, source, link}] (pure, reads the folder only). */
export function wantedLinks(pack, dir, root = claudeRoot()) {
  const spec = pack.links ?? detectLinks(dir);
  const out = [];
  const seen = new Set();
  let real;
  try { real = fs.realpathSync(dir); } catch { return out; }
  const add = (kind, source, name) => {
    let rs;
    try { rs = fs.realpathSync(source); } catch { return; }
    if (rs !== real && !isInside(rs, real)) return;            // a link inside the pack that leaves the pack
    if (kind === 'skills' && !fs.existsSync(path.join(source, 'SKILL.md'))) return;
    if (kind === 'agents' && (!source.endsWith('.md') || !fs.statSync(source).isFile() || /^readme\.md$/i.test(path.basename(source)))) return;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return;
    const link = path.join(root, kind, name);
    if (seen.has(link)) return;
    seen.add(link);
    out.push({ kind, source, link });
  };
  for (const kind of ['skills', 'agents']) for (const item of spec[kind] ?? []) {
    if (typeof item === 'string') for (const source of expand(dir, item)) add(kind, source, path.basename(source));
    else add(kind, path.join(dir, item.path), item.as);
  }
  return out;
}

function current(link) {
  let st;
  try { st = fs.lstatSync(link); } catch { return { state: 'free' }; }
  if (!st.isSymbolicLink()) return { state: 'file' };
  return { state: 'link', target: path.resolve(path.dirname(link), fs.readlinkSync(link)) };
}

/**
 * Make the links of one pack. `owned` = the links this pack made before (from the record); those that
 * are no longer wanted are removed. → { links: [{link, target, kind}], created, kept, removed, skipped: [{link, reason}] }
 */
export function applyPackLinks(p, id, wanted, owned = []) {
  const res = { links: [], created: [], kept: [], removed: [], skipped: [] };
  const mine = packDir(p, id);
  const want = new Set(wanted.map((w) => w.link));
  for (const old of owned) {
    if (want.has(old.link)) continue;
    const cur = current(old.link);
    if (cur.state === 'link' && (cur.target === old.target || isInside(cur.target, mine))) { fs.unlinkSync(old.link); res.removed.push(old.link); }
  }
  for (const w of wanted) {
    const cur = current(w.link);
    if (cur.state === 'file') { res.skipped.push({ link: w.link, reason: 'your own file or folder is there; left as it is' }); continue; }
    if (cur.state === 'link') {
      if (cur.target === w.source) { res.kept.push(w.link); res.links.push({ link: w.link, target: w.source, kind: w.kind }); continue; }
      if (!isInside(cur.target, packsRoot(p))) { res.skipped.push({ link: w.link, reason: 'a link to something else is there; left as it is' }); continue; }
      if (!isInside(cur.target, mine)) { res.skipped.push({ link: w.link, reason: `the pack "${path.relative(packsRoot(p), cur.target).split(path.sep)[0]}" already has this name; left as it is` }); continue; }
      fs.unlinkSync(w.link);
    }
    ensureDir(path.dirname(w.link));
    fs.symlinkSync(w.source, w.link);
    res.created.push(w.link);
    res.links.push({ link: w.link, target: w.source, kind: w.kind });
  }
  return res;
}

/** Remove the recorded links that still point where we put them. → { removed, left } */
export function removePackLinks(p, id, owned = []) {
  const res = { removed: [], left: [] };
  for (const l of owned) {
    const cur = current(l.link);
    if (cur.state === 'link' && (cur.target === l.target || isInside(cur.target, packDir(p, id)))) { fs.unlinkSync(l.link); res.removed.push(l.link); }
    else if (cur.state !== 'free') res.left.push(l.link);
  }
  return res;
}

// ── MCP packs ─────────────────────────────────────────────────────────────────
async function optionalServer(ctx, name) {
  const file = path.join(ctx.app, 'modules', 'tools', 'servers.mjs');
  if (!fs.existsSync(file)) throw new Error('This install has no tools module, so it cannot add MCP servers.');
  const m = await import(pathToFileURL(file).href);
  const server = m.findOptional?.(name);
  if (!server?.optIn) throw new Error(`The tools module has no optional MCP server "${name}".`);
  return { server, args: m.optionalAddArgs(server) };
}

/** Names of the MCP servers in the user's Claude Code config (names only; nothing else is read out). */
function userMcpNames() {
  try { return new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')).mcpServers ?? {})); } catch { return new Set(); }
}

async function installMcp(ctx, pack) {
  if (!ctx.which('claude')) throw new Error('The claude command is not installed. Install Claude Code, then run this again.');
  const { server, args } = await optionalServer(ctx, pack.source.server);
  if (userMcpNames().has(server.name)) return { preexisting: true, server: server.name, detail: `an MCP server named "${server.name}" is already registered; left as it is` };
  const r = ctx.sh('claude', args, { timeout: 60000 });
  if (r.code !== 0) throw new Error(`Could not register the MCP server ${server.name}: ${firstLine(r)}`);
  return { preexisting: false, server: server.name, detail: `MCP server ${server.name}` };
}

// ── install / remove / update ────────────────────────────────────────────────
/**
 * Install one pack (or bring it to the pinned version). Throws with a clear message on failure;
 * nothing is recorded then. → { id, type, detail, created, kept, skipped, after }
 */
export async function installPack(ctx, pack) {
  const p = ctx.paths;
  const state = loadState(p);
  const prev = state.packs[pack.id];
  const rec = { type: pack.type, title: pack.title, at: new Date().toISOString() };
  const out = { id: pack.id, type: pack.type, detail: '', created: [], kept: [], skipped: [], after: pack.after ?? [] };
  if (pack.type === 'plugin') {
    const r = installPlugin(ctx, pack);
    Object.assign(rec, { marketplace: pack.source.marketplace, repo: pack.source.repo, plugin: pack.source.plugin, preexisting: prev ? !!prev.preexisting : r.preexisting });
    out.detail = r.detail;
  } else if (pack.type === 'mcp') {
    const r = await installMcp(ctx, pack);
    Object.assign(rec, { server: r.server, preexisting: prev ? !!prev.preexisting : r.preexisting });
    out.detail = r.detail;
  } else if (pack.type === 'git') {
    const dir = packDir(p, pack.id);
    const same = prev?.sha && prev.sha === pack.source.sha && prev.source?.ref === pack.source.ref && fs.existsSync(dir);
    const sha = same ? prev.sha : fetchGit(ctx, pack);
    const wanted = wantedLinks(pack, dir);
    const linkSpec = pack.custom ? (pack.links ?? detectLinks(dir)) : undefined;
    const r = applyPackLinks(p, pack.id, wanted, prev?.links ?? []);
    Object.assign(rec, { source: { url: pack.source.url, ref: pack.source.ref, sparse: pack.source.sparse }, sha, links: r.links, custom: pack.custom || undefined, linkSpec });
    Object.assign(out, { created: r.created, kept: r.kept, skipped: r.skipped, sha });
    const n = (k) => r.links.filter((l) => l.kind === k).length;
    out.detail = `${n('skills')} skill(s)${n('agents') ? ` and ${n('agents')} agent(s)` : ''} linked, at ${/^[0-9a-f]{40}$/.test(pack.source.ref) ? sha.slice(0, 12) : pack.source.ref}`;
    if (!r.links.length && !r.skipped.length) out.detail = 'downloaded, but it has no skills or agents in the usual folders (skills/*, agents/*.md)';
  } else throw new Error(`pack ${pack.id}: unknown type "${pack.type}"`);
  const fresh = loadState(p);
  fresh.packs[pack.id] = rec;
  saveState(p, fresh);
  ctx.set('packs.enabled', Object.keys(fresh.packs));
  return out;
}

/** Remove one installed pack: exactly what the record says we made. → { id, detail, left } */
export async function removePack(ctx, id) {
  const p = ctx.paths;
  const state = loadState(p);
  const rec = state.packs[id];
  if (!rec) throw new Error(`The pack "${id}" is not installed. See what is: 0to1 packs list`);
  const out = { id, detail: '', left: [] };
  if (rec.type === 'git') {
    const r = removePackLinks(p, id, rec.links ?? []);
    out.left = r.left;
    if (fs.existsSync(packDir(p, id))) rmTree(p, packDir(p, id));
    out.detail = `removed ${r.removed.length} link(s) and the download`;
  } else if (rec.preexisting) {
    out.detail = 'it was installed before Mission Control; left in Claude Code, only the record was removed';
  } else if (rec.type === 'plugin') {
    const full = `${rec.plugin}@${rec.marketplace}`;
    const r = ctx.sh('claude', ['plugin', 'uninstall', full, '--scope', 'user'], { timeout: 120000 });
    if (r.code !== 0) throw new Error(`Could not uninstall the plugin ${full}: ${firstLine(r)}`);
    out.detail = `uninstalled the plugin ${full}`;
  } else if (rec.type === 'mcp') {
    const r = ctx.sh('claude', ['mcp', 'remove', '--scope', 'user', rec.server], { timeout: 60000 });
    if (r.code !== 0) throw new Error(`Could not remove the MCP server ${rec.server}: ${firstLine(r)}`);
    out.detail = `removed the MCP server ${rec.server}`;
  }
  delete state.packs[id];
  saveState(p, state);
  ctx.set('packs.enabled', Object.keys(state.packs));
  const priv = ctx.get('private.packs') ?? [];
  if (priv.includes(id)) ctx.set('private.packs', priv.filter((x) => x !== id));
  return out;
}

/**
 * Update one installed pack. A catalog git pack moves to the catalog's pinned version; your own git
 * pack moves to `ref` (or is fetched again at its ref); a plugin is updated by Claude Code.
 */
export async function updatePack(ctx, id, { ref } = {}) {
  const p = ctx.paths;
  const rec = loadState(p).packs[id];
  if (!rec) throw new Error(`The pack "${id}" is not installed.`);
  if (rec.type === 'mcp') return { id, detail: 'nothing to update: the server version is pinned by Mission Control' };
  if (rec.type === 'plugin') {
    if (rec.preexisting) return { id, detail: 'you installed this plugin yourself; update it with: claude plugin update' };
    const a = pluginArgs({ source: rec });
    const m = ctx.sh('claude', a.marketplaceUpdate, { timeout: 300000 });
    if (m.code !== 0) throw new Error(`Could not refresh the marketplace ${rec.marketplace}: ${firstLine(m)}`);
    const r = ctx.sh('claude', a.update, { timeout: 300000 });
    if (r.code !== 0) throw new Error(`Could not update the plugin ${rec.plugin}@${rec.marketplace}: ${firstLine(r)}`);
    return { id, detail: 'updated by Claude Code. Restart running agents to use it.' };
  }
  const known = byId(id);
  if (known && ref) throw new Error(`"${id}" is a catalog pack. Its version comes with Mission Control: run 0to1 update, then 0to1 packs update ${id}`);
  let pack;
  if (known) {
    if (rec.sha === known.source.sha && fs.existsSync(packDir(p, id))) {
      const r = await installPack(ctx, known);       // repairs links, downloads nothing
      return { ...r, detail: `already at ${known.source.ref.slice(0, 20)}; ${r.created.length} link(s) repaired` };
    }
    pack = known;
  } else {
    const next = ref ?? rec.source.ref;
    const bad = gitRefProblem(next);
    if (bad) throw new Error(bad);
    pack = { ...findPack(p, id), source: { ...rec.source, ref: next, sha: SHA.test(next) ? next : undefined } };
    const s = loadState(p); s.packs[id] = { ...rec, sha: undefined }; saveState(p, s);   // force a new download
  }
  const r = await installPack(ctx, pack);
  return { ...r, detail: `now at ${r.sha?.slice(0, 12)}: ${r.detail}` };
}

// ── status ────────────────────────────────────────────────────────────────────
/** Every catalog pack plus the user's own packs, with what is installed. */
export function listPacks(ctx) {
  const state = loadState(ctx.paths);
  const priv = new Set(ctx.get('private.packs') ?? []);
  const row = (pack) => {
    const rec = state.packs[pack.id];
    return {
      ...pack, installed: !!rec, installedAt: rec?.at ?? null, sha: rec?.sha ?? null,
      links: rec?.links?.length ?? 0, inPrivate: priv.has(pack.id),
      outdated: !!(rec && pack.type === 'git' && !pack.custom && rec.sha !== pack.source.sha),
    };
  };
  const own = Object.keys(state.packs).filter((id) => !byId(id)).map((id) => findPack(ctx.paths, id)).filter(Boolean);
  return [...CATALOG.map(row), ...own.map((x) => ({ ...row(x), group: 'own' }))];
}

// ── private mode (opt-in per pack) ───────────────────────────────────────────
/** Turn a pack on or off for private mode. Only installed git packs that are marked safe can go in. */
export function setPrivate(ctx, id, on) {
  const cur = new Set(ctx.get('private.packs') ?? []);
  if (!on) { cur.delete(id); ctx.set('private.packs', [...cur]); return [...cur]; }
  const pack = findPack(ctx.paths, id);
  const rec = loadState(ctx.paths).packs[id];
  if (!pack || !rec) throw new Error(`The pack "${id}" is not installed. Install it first: 0to1 packs add ${id}`);
  if (pack.type !== 'git') throw new Error(`"${id}" is a ${pack.type === 'plugin' ? 'Claude Code plugin' : 'MCP server'}. Private mode has its own config and cannot use it.`);
  if (pack.private === false) throw new Error(`"${id}" is not marked safe for private mode (it starts other agents or sends data to its own services).`);
  cur.add(id);
  ctx.set('private.packs', [...cur]);
  return [...cur];
}

/**
 * The skills that private mode may load: [{ name, dir, pack }]. Only packs listed in the config key
 * `private.packs`, installed from git, not marked `private: false`, and whose SKILL.md does not say
 * `private: false`. Private mode calls this; nothing here changes a file.
 */
export function privateSkillDirs(ctx) {
  const state = loadState(ctx.paths);
  const out = [];
  const seen = new Set();
  for (const id of ctx.get('private.packs') ?? []) {
    const rec = state.packs[id];
    const pack = findPack(ctx.paths, id);
    if (!rec || rec.type !== 'git' || !pack || pack.private === false) continue;
    for (const l of rec.links ?? []) {
      if (l.kind !== 'skills' || !isInside(l.target, packDir(ctx.paths, id)) && l.target !== packDir(ctx.paths, id)) continue;
      const name = path.basename(l.link);
      let head = '';
      try { head = fs.readFileSync(path.join(l.target, 'SKILL.md'), 'utf8').split(/^---\s*$/m)[1] ?? ''; } catch { continue; }
      if (/^private:\s*false\s*$/m.test(head) || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, dir: l.target, pack: id });
    }
  }
  return out;
}
