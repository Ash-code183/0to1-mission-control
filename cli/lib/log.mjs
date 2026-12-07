const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const color = { dim: c(2), bold: c(1), red: c(31), green: c(32), yellow: c(33), cyan: c(36) };

export const log = {
  info: (...a) => console.log(...a),
  ok: (...a) => console.log(color.green('✓'), ...a),
  warn: (...a) => console.log(color.yellow('!'), ...a),
  err: (...a) => console.error(color.red('✗'), ...a),
  step: (...a) => console.log(color.cyan('→'), ...a),
  dim: (...a) => console.log(color.dim(a.join(' '))),
};
