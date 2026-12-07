// Ranked keyword search (BM25) over shared facts, chat summaries and an optional learnings export.
import fs from 'node:fs';
import path from 'node:path';
import { memDirs, parseSummary } from './roster.mjs';
import { listFacts, OVERFLOW_FILE } from './facts.mjs';

const STOP = new Set('a an and are as at be but by for from has have how i in is it its of on or that the this to was we what when where which who why will with you your'.split(' '));

export function tokenize(text) {
  return String(text).toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g)?.flatMap((t) => {
    const parts = t.split(/[_-]+/).filter(Boolean);
    return parts.length > 1 ? [t, ...parts] : [t];
  }).filter((t) => t.length > 1 && !STOP.has(t)) ?? [];
}

/** Documents to search: [{kind: 'fact'|'chat'|'learning', file, title, text}] */
export function collectDocs(home, { learningsFile } = {}) {
  const d = memDirs(home);
  const docs = [];
  for (const f of listFacts(d.shared)) docs.push({ kind: 'fact', file: f.file, title: `${f.name} ${f.description}`, text: f.body });
  for (const f of listFacts(d.chats)) {
    const raw = fs.readFileSync(f.file, 'utf8');
    docs.push({ kind: 'chat', file: f.file, title: parseSummary(raw, f.base.slice(0, -3)).label, text: raw });
  }
  // Optional: a JSON export of engine learnings: [{title?, text|content|body, repo?}] or ["text", …].
  const lf = learningsFile || path.join(d.root, 'learnings.json');
  try {
    const arr = JSON.parse(fs.readFileSync(lf, 'utf8'));
    (Array.isArray(arr) ? arr : arr.learnings ?? []).forEach((x, i) => {
      const text = typeof x === 'string' ? x : x.text ?? x.content ?? x.body ?? '';
      if (text) docs.push({ kind: 'learning', file: `${lf}#${i}`, title: typeof x === 'string' ? '' : [x.title, x.repo].filter(Boolean).join(' '), text });
    });
  } catch { /* no export: fine */ }
  return docs.filter((x) => path.basename(x.file) !== OVERFLOW_FILE);
}

function snippet(doc, terms) {
  let best = '';
  let bestScore = 0;
  for (const line of `${doc.title}\n${doc.text}`.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t === '---') continue;
    const toks = new Set(tokenize(t));
    const score = terms.reduce((n, q) => n + (toks.has(q) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best.length > 200 ? `${best.slice(0, 199)}…` : best;
}

/** BM25 (k1 1.2, b 0.75). Title words count three times. → [{file, kind, score, title, snippet}] best first. */
export function search(docs, query, { limit = 8 } = {}) {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length || !docs.length) return [];
  const k1 = 1.2;
  const b = 0.75;
  const rows = docs.map((doc) => {
    const title = tokenize(doc.title);
    const toks = [...title, ...title, ...title, ...tokenize(doc.text)];
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { doc, tf, len: toks.length };
  });
  const avg = rows.reduce((n, r) => n + r.len, 0) / rows.length || 1;
  const df = new Map(terms.map((t) => [t, rows.filter((r) => r.tf.has(t)).length]));
  const out = [];
  for (const r of rows) {
    let score = 0;
    for (const t of terms) {
      const f = r.tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (rows.length - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * r.len) / avg)));
    }
    if (score > 0) out.push({ file: r.doc.file, kind: r.doc.kind, score: Number(score.toFixed(4)), title: r.doc.title.trim(), snippet: snippet(r.doc, terms) });
  }
  return out.sort((x, y) => y.score - x.score || x.file.localeCompare(y.file)).slice(0, limit);
}
