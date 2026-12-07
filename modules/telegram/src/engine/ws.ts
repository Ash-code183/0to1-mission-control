export class ReconnectingWs {
  private ws: WebSocket | null = null; private delay: number; private stopped = false; private timer: ReturnType<typeof setTimeout> | null = null; onOpen?: () => void;
  constructor(private url: string, private onMessage: (d: unknown) => void, private o: { minDelayMs?: number; maxDelayMs?: number; WebSocketImpl?: typeof WebSocket } = {}) { this.delay = o.minDelayMs ?? 1000; }
  private schedule() {
    if (this.stopped) return;
    this.timer = setTimeout(() => { this.timer = null; this.start(); }, this.delay);
    this.delay = Math.min(this.delay * 2, this.o.maxDelayMs ?? 30000);
  }
  start() {
    if (this.stopped) return; const Impl = this.o.WebSocketImpl ?? WebSocket;
    let ws: WebSocket;
    try { ws = new Impl(this.url); } catch { this.schedule(); return; }
    this.ws = ws;
    ws.onopen = () => { this.delay = this.o.minDelayMs ?? 1000; this.onOpen?.(); };
    ws.onmessage = (ev: MessageEvent) => { try { this.onMessage(JSON.parse(String(ev.data))); } catch { /* ignore non-JSON */ } };
    ws.onclose = () => { if (this.ws !== ws) return; this.ws = null; this.schedule(); };
    ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
  }
  send(obj: unknown): boolean { if (!this.ws || this.ws.readyState !== 1) return false; this.ws.send(JSON.stringify(obj)); return true; }
  close() { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; this.ws?.close(); }
}
