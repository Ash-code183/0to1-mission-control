import { execFile } from 'node:child_process'; import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
export class Tmux {
  constructor(private bin: string, private sock: string, private run: (b: string, a: string[]) => Promise<{ stdout: string; stderr: string }> = execFileAsync as any) {}
  private t(args: string[]) { return this.run(this.bin, ['-S', this.sock, ...args]); }
  async paste(target: string, text: string) { await this.t(['send-keys', '-t', target, '-l', '--', text]); await new Promise(r => setTimeout(r, 300)); await this.t(['send-keys', '-t', target, 'Enter']); }
  async interrupt(target: string) { await this.t(['send-keys', '-t', target, 'Escape']); }
  async hasSession(name: string) { try { await this.t(['has-session', '-t', `=${name}`]); return true; } catch { return false; } }
}
