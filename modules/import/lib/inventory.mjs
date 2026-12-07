// What a Claude Code setup holds: skills, agents, rules, CLAUDE.md, plugins, MCP servers, the Claude
// Desktop app's MCP servers, per-project memories and recent conversations. Reads only.
//
// Secret rule: an MCP server's env VALUES, headers and argument values never leave this file. The
// inventory carries names, the command, the count of arguments and the origin of a URL. Nothing else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEAD_BYTES = 512 * 1024; // how much of a transcript we read to find its folder and first prompt
const JSON_MAX_BYTES = 32 * 1024 * 1024;

/** The Claude Code config folder of a user: ~/.claude (the folder dashboard agents use). */
export const claudeDir = (home = os.homedir()) => path.join(home, '.claude');
/** Claude Code's user config file (holds the user MCP servers). */
export const claudeJson = (home = os.homedir()) => path.join(home, '.claude.json');
/** The Claude Desktop app's config file. */
export function desktopConfigPath(platform = process.platform, home = os.homedir()) {
  return platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    : path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
}

// ---------- secrets ----------
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|PRIVATE/i;
const TOKEN_SHAPE = /^(sk-|ghp_|gho_|github_pat_|xox[abprs]-|tvly-|AKIA|AIza|Bearer\s)/;
const URL_WITH_LOGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/\s@]+:[^/\s@]+@/i;

/** True when an env variable (or a bare value: pass name '') looks like a secret. Errs on the side of "secret". */
export function looksSecret(name, value) {
  if (name && SECRET_NAME.test(name)) return true;
  const v = String(value ?? '');
  if (!v) return false;
  if (TOKEN_SHAPE.test(v) || URL_WITH_LOGIN.test(v)) return true;
  if (/^https?:\/\//i.test(v)) return /[?&][^=&]+=/.test(v); // a URL with a query string may carry a key
  if (/^[./~]/.test(v)) return false; // a path
  return /^[A-Za-z0-9_\-+/=.]{32,}$/.test(v) && /[0-9]/.test(v) && /[A-Za-z]/.test(v);
}

/** True when the arguments of an MCP server seem to hold a secret (for example `--api-key abc`). */
export function argsHaveSecret(args) {
  if (!Array.isArray(args)) return false;
  return args.some((a, i) => {
    const s = String(a ?? '');
    const eq = /^(?:--?)?([A-Za-z][A-Za-z0-9_-]*)=(.+)$/.exec(s);
    if (eq) return looksSecret(eq[1], eq[2]);
    if (/^--?[A-Za-z]/.test(s)) return SECRET_NAME.test(s) && i + 1 < args.length && !String(args[i + 1]).startsWith('-');
    return looksSecret('', s);
  });
}

/** scheme://host[:port] of a URL. The path and the query are dropped: they can hold a key. */
export function originOf(url) {
  try {
    const u = new URL(String(url));
    return `${u.protocol}//${u.host}`;
  } catch {
    return '';
  }
}

/** A URL we may copy as it is: no login part and no query string. */
export function cleanUrl(url) {
  try {
    const u = new URL(String(url));
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && !u.search;
  } catch {
    return false;
  }
}

// ---------- small readers ----------
function readJsonSafe(file, problems) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  if (st.size > JSON_MAX_BYTES) { problems?.push({ file, problem: 'the file is too large to read' }); return null; }
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (doc && typeof doc === 'object' && !Array.isArray(doc)) return doc;
    problems?.push({ file, problem: 'not a JSON object' });
  } catch {
    problems?.push({ file, problem: 'not valid JSON' }); // the parser message can quote file content: leave it out
  }
  return null;
}

const lsNames = (dir) => { try { return fs.readdirSync(dir).filter((n) => !n.startsWith('.')).sort(); } catch { return []; } };

/** `description:` of a markdown file's front matter, cut to one short line. */
function describe(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const head = buf.toString('utf8', 0, n).split(/^---\s*$/m)[1] ?? '';
    const m = /^description:\s*(.+)$/m.exec(head);
    const d = (m?.[1] ?? '').trim().replace(/^["'>|-]+\s*|["']$/g, '');
    return d.length > 90 ? `${d.slice(0, 89)}…` : d;
  } catch {
    return '';
  }
}

// ---------- parts ----------
export function listSkills(dir) {
  const base = path.join(dir, 'skills');
  return lsNames(base).filter((n) => fs.existsSync(path.join(base, n, 'SKILL.md')))
    .map((name) => ({ name, description: describe(path.join(base, name, 'SKILL.md')) }));
}

export function listAgents(dir) {
  const base = path.join(dir, 'agents');
  return lsNames(base).filter((n) => n.endsWith('.md') && fs.existsSync(path.join(base, n)))
    .map((n) => ({ name: n.slice(0, -3), file: path.join(base, n), description: describe(path.join(base, n)) }));
}

export function listRules(dir) {
  return lsNames(path.join(dir, 'rules')).filter((n) => n.endsWith('.md'));
}

/** Where a marketplace comes from, as the word `claude plugin marketplace add` takes. null = cannot be added again. */
export function marketSource(entry) {
  const s = entry?.source;
  if (!s || typeof s !== 'object') return null;
  const v = s.source === 'github' ? s.repo : s.source === 'git' || s.source === 'url' ? s.url : null;
  if (typeof v !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/:@+~-]*$/.test(v) || URL_WITH_LOGIN.test(v)) return null;
  return v;
}

/** Plugins from the two documents of <claude dir>/plugins. → [{id, name, marketplace, version, scope, source}] */
export function parsePlugins(installed, markets) {
  const out = [];
  for (const [id, rows] of Object.entries(installed?.plugins ?? {})) {
    const at = id.lastIndexOf('@');
    if (at <= 0) continue;
    const row = Array.isArray(rows) ? rows[0] ?? {} : {};
    const marketplace = id.slice(at + 1);
    out.push({
      id, name: id.slice(0, at), marketplace,
      version: typeof row.version === 'string' ? row.version : '',
      scope: typeof row.scope === 'string' ? row.scope : 'user',
      source: marketSource(markets?.[marketplace]),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function listPlugins(dir, problems) {
  const installed = readJsonSafe(path.join(dir, 'plugins', 'installed_plugins.json'), problems);
  const markets = readJsonSafe(path.join(dir, 'plugins', 'known_marketplaces.json'), problems);
  return parsePlugins(installed, markets);
}

/** One MCP server as the inventory shows it. No values of env, headers or arguments. */
export function describeMcp(name, s, source) {
  const type = typeof s?.type === 'string' ? s.type : s?.url ? 'http' : 'stdio';
  const env = s?.env && typeof s.env === 'object' ? s.env : {};
  const names = Object.keys(env);
  return {
    name, source, type,
    command: type === 'stdio' ? String(s?.command ?? '') : '',
    args: Array.isArray(s?.args) ? s.args.length : 0,
    url: s?.url ? originOf(s.url) : '',
    env: names,
    secretEnv: names.filter((n) => looksSecret(n, env[n])),
    headers: Object.keys(s?.headers && typeof s.headers === 'object' ? s.headers : {}).length,
    secretArgs: argsHaveSecret(s?.args),
  };
}

/** The raw `mcpServers` map of a config file ({} when missing or broken). The values hold secrets: never print them. */
export function rawMcp(file, problems) {
  const doc = readJsonSafe(file, problems);
  const m = doc?.mcpServers;
  return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
}

export const describeMcpMap = (map, source) =>
  Object.entries(map).filter(([, s]) => s && typeof s === 'object').map(([n, s]) => describeMcp(n, s, source)).sort((a, b) => a.name.localeCompare(b.name));

/** Per-project memory folders: <claude dir>/projects/<slug>/memory with *.md files. */
export function listMemory(dir) {
  const root = path.join(dir, 'projects');
  const out = [];
  for (const project of lsNames(root)) {
    const mem = path.join(root, project, 'memory');
    const facts = lsNames(mem).filter((n) => n.endsWith('.md') && n !== 'MEMORY.md').length;
    if (facts) out.push({ project, dir: mem, facts });
  }
  return out;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join(' ');
}

/** The first HEAD_BYTES of a transcript: its folder and its first user prompt. Never reads a whole (maybe huge) file. */
export function readChatHead(file, size) {
  let text = '';
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(size, HEAD_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    text = buf.toString('utf8', 0, n);
  } catch {
    return { cwd: '', prompt: '' };
  }
  const lines = text.split('\n');
  if (size > HEAD_BYTES) lines.pop(); // the last line is cut off
  let cwd = '';
  let prompt = '';
  for (const line of lines) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object') continue;
    if (!cwd && typeof o.cwd === 'string' && path.isAbsolute(o.cwd)) cwd = o.cwd;
    if (!prompt && o.type === 'user' && !o.isMeta && !o.isSidechain && o.message) {
      const t = textOf(o.message.content).replace(/\s+/g, ' ').trim();
      if (t && !t.startsWith('<')) prompt = t.length > 80 ? `${t.slice(0, 79)}…` : t; // "<…>" = command output and reminders
    }
    if (cwd && prompt) break;
  }
  return { cwd, prompt };
}

/**
 * Recent conversations: <claude dir>/projects/<slug>/<session id>.jsonl, newest first.
 * → { total, chats: [{sessionId, project, cwd, prompt, lastActivity, bytes, file}] }
 * `excludeCwd`: folders whose conversations are left out (the dashboard's own chats).
 */
export function listChats(dir, { limit = 20, excludeCwd = [] } = {}) {
  const root = path.join(dir, 'projects');
  const files = [];
  for (const project of lsNames(root)) {
    for (const n of lsNames(path.join(root, project))) {
      if (!n.endsWith('.jsonl') || !SESSION_ID.test(n.slice(0, -6))) continue;
      const file = path.join(root, project, n);
      try {
        const st = fs.statSync(file);
        if (st.isFile() && st.size > 0) files.push({ file, project, sessionId: n.slice(0, -6), mtimeMs: st.mtimeMs, bytes: st.size });
      } catch { /* gone */ }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const inside = (cwd) => excludeCwd.some((x) => x && (cwd === x || cwd.startsWith(x + path.sep)));
  const chats = [];
  for (const f of files) {
    if (chats.length >= limit) break;
    const { cwd, prompt } = readChatHead(f.file, f.bytes);
    if (cwd && inside(cwd)) continue;
    chats.push({ sessionId: f.sessionId, project: f.project, cwd, prompt, lastActivity: new Date(f.mtimeMs).toISOString(), bytes: f.bytes, file: f.file });
  }
  return { total: files.length, chats };
}

/**
 * The whole inventory of this machine. Shape (also the JSON of `0to1 import --list --json`):
 * { claudeDir, found, skills: [{name, description}], agents: [{name, file, description}], rules: [name],
 *   claudeMd: bool, plugins: [{id, name, marketplace, version, scope, source}],
 *   mcp: [{name, source: 'claude-code', type, command, args: <count>, url: <origin>, env: [names], secretEnv: [names], headers: <count>, secretArgs: bool}],
 *   desktopMcp: [same, source: 'claude-desktop'], desktopConfig: <path>,
 *   memory: [{project, dir, facts}], chats: [{sessionId, project, cwd, prompt, lastActivity, bytes, file}], chatsTotal,
 *   problems: [{file, problem}] }
 */
export function inventory({ home = os.homedir(), platform = process.platform, chatLimit = 20, excludeCwd = [] } = {}) {
  const dir = claudeDir(home);
  const problems = [];
  const desktopConfig = desktopConfigPath(platform, home);
  const { total, chats } = listChats(dir, { limit: chatLimit, excludeCwd });
  return {
    claudeDir: dir,
    found: fs.existsSync(dir),
    skills: listSkills(dir),
    agents: listAgents(dir),
    rules: listRules(dir),
    claudeMd: fs.existsSync(path.join(dir, 'CLAUDE.md')),
    plugins: listPlugins(dir, problems),
    mcp: describeMcpMap(rawMcp(claudeJson(home), problems), 'claude-code'),
    desktopMcp: describeMcpMap(rawMcp(desktopConfig, problems), 'claude-desktop'),
    desktopConfig,
    memory: listMemory(dir),
    chats,
    chatsTotal: total,
    problems,
  };
}

/** True when the inventory holds nothing to bring in. */
export function isEmpty(inv) {
  return !inv.skills.length && !inv.agents.length && !inv.rules.length && !inv.claudeMd && !inv.plugins.length
    && !inv.mcp.length && !inv.desktopMcp.length && !inv.memory.length && !inv.chats.length;
}
