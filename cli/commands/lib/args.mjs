// Tiny flag parser shared by the built-in commands.
// parseFlags(['--out', 'x', '-f', 'a'], { bool: ['f'], str: ['out'], alias: { f: 'follow' } })
//   → { flags: { out: 'x', follow: true }, rest: ['a'] }
export function parseFlags(argv, { bool = [], str = [], alias = {} } = {}) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { rest.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith('-') || a === '-') { rest.push(a); continue; }
    let name = a.replace(/^--?/, '');
    let inline;
    const eq = name.indexOf('=');
    if (eq > 0) { inline = name.slice(eq + 1); name = name.slice(0, eq); }
    const key = alias[name] ?? name;
    if (bool.includes(name) || bool.includes(key)) flags[key] = true;
    else if (str.includes(name) || str.includes(key)) {
      const v = inline ?? argv[++i];
      if (v === undefined) throw new Error(`--${name} needs a value`);
      flags[key] = v;
    } else throw new Error(`unknown option ${a}`);
  }
  return { flags, rest };
}

/** Print rows as an aligned table. rows: string[][] */
export function table(rows, { indent = '' } = {}) {
  if (!rows.length) return '';
  const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => strip(r[c] ?? '').length)));
  return rows
    .map((r) => indent + r.map((cell, c) => (c === r.length - 1 ? String(cell ?? '') : String(cell ?? '') + ' '.repeat(widths[c] - strip(cell ?? '').length))).join('  ').trimEnd())
    .join('\n');
}
