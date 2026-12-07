// Links from ~/.claude/{agents,skills,rules} to the enabled modules' Claude content.
// Rules: never replace a real file or folder; never replace a link that points outside our app;
// record every link we own in <home>/state/links.json so uninstall can remove exactly those.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDir, readJson, writeJson } from '../../lib/fsutil.mjs';
import { isInside } from './enginefile.mjs';

export const KINDS = ['agents', 'skills', 'rules'];
export const linksFile = (p) => path.join(p.state, 'links.json');
export const claudeDir = () => path.join(os.homedir(), '.claude');

/** Expand a simple glob ("agents/*.md", "skills/*", "rules/a.md") relative to dir. `*` matches inside one path part. */
export function expandGlob(dir, pattern) {
  const parts = pattern.split('/').filter(Boolean);
  let found = [dir];
  for (const part of parts) {
    const next = [];
    const re = part.includes('*') ? new RegExp('^' + part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$') : null;
    for (const base of found) {
      if (!re) {
        const f = path.join(base, part);
        if (fs.existsSync(f)) next.push(f);
        continue;
      }
      let names = [];
      try { names = fs.readdirSync(base); } catch { /* not a folder */ }
      for (const n of names.sort()) if (!n.startsWith('.') && re.test(n)) next.push(path.join(base, n));
    }
    found = next;
  }
  return found;
}

/** What should be linked: [{kind, source, link, module}] */
export function wantedLinks(mods, root = claudeDir()) {
  const out = [];
  for (const m of mods) for (const kind of KINDS) for (const g of m.claude?.[kind] ?? []) {
    for (const source of expandGlob(m.dir, g)) out.push({ kind, source, link: path.join(root, kind, path.basename(source)), module: m.id });
  }
  return out;
}

function currentTarget(link) {
  let st;
  try { st = fs.lstatSync(link); } catch { return { state: 'free' }; }
  if (!st.isSymbolicLink()) return { state: 'file' };
  return { state: 'link', target: path.resolve(path.dirname(link), fs.readlinkSync(link)) };
}

/**
 * Create the links. → {created, kept, skipped:[{link, reason}], removed}
 * Also removes links we recorded earlier that are no longer wanted (module turned off).
 */
export function applyLinks(p, mods, app, { root = claudeDir() } = {}) {
  const res = { created: [], kept: [], skipped: [], removed: [] };
  const wanted = wantedLinks(mods, root);
  const record = readJson(linksFile(p), { links: [] });
  const owned = new Map((record.links ?? []).map((l) => [l.link, l]));
  const wantedSet = new Set(wanted.map((w) => w.link));

  for (const old of owned.values()) {
    if (wantedSet.has(old.link)) continue;
    const cur = currentTarget(old.link);
    if (cur.state === 'link' && (cur.target === old.target || isInside(cur.target, app))) {
      fs.unlinkSync(old.link);
      res.removed.push(old.link);
    }
    owned.delete(old.link);
  }

  const taken = new Set();
  for (const w of wanted) {
    if (taken.has(w.link)) { res.skipped.push({ link: w.link, reason: `two modules ship ${path.basename(w.link)}; kept the first` }); continue; }
    taken.add(w.link);
    const cur = currentTarget(w.link);
    if (cur.state === 'file') { res.skipped.push({ link: w.link, reason: 'your own file is there; left as is' }); owned.delete(w.link); continue; }
    if (cur.state === 'link') {
      if (cur.target === w.source) { res.kept.push(w.link); owned.set(w.link, rec(w)); continue; }
      if (!isInside(cur.target, app)) { res.skipped.push({ link: w.link, reason: 'a link to something else is there; left as is' }); owned.delete(w.link); continue; }
      fs.unlinkSync(w.link);
    }
    ensureDir(path.dirname(w.link));
    fs.symlinkSync(w.source, w.link);
    owned.set(w.link, rec(w));
    res.created.push(w.link);
  }
  writeJson(linksFile(p), { links: [...owned.values()] });
  return res;
}

const rec = (w) => ({ link: w.link, target: w.source, kind: w.kind, module: w.module });

/** Remove every recorded link that still points where we put it. → {removed, left} */
export function removeLinks(p) {
  const record = readJson(linksFile(p), { links: [] });
  const res = { removed: [], left: [] };
  for (const l of record.links ?? []) {
    const cur = currentTarget(l.link);
    if (cur.state === 'link' && cur.target === l.target) {
      fs.unlinkSync(l.link);
      res.removed.push(l.link);
    } else if (cur.state !== 'free') res.left.push(l.link);
  }
  writeJson(linksFile(p), { links: [] });
  return res;
}
