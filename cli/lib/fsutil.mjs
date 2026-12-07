import fs from 'node:fs';
import path from 'node:path';

export function ensureDir(dir, mode = 0o755) {
  fs.mkdirSync(dir, { recursive: true, mode });
  return dir;
}

/** Write a file atomically (tmp + rename) with the given mode. */
export function writeAtomic(file, data, mode = 0o644) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data, { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw new Error(`cannot parse ${file}: ${err.message}`);
  }
}

export function writeJson(file, obj, mode = 0o644) {
  writeAtomic(file, JSON.stringify(obj, null, 2) + '\n', mode);
}

export function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}
