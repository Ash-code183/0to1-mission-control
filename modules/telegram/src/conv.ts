import { ReconnectingWs } from './engine/ws.js';
import type { ConvEvent } from './engine/types.js';
import type { ConvSender } from './input.js';

export class ConvHub implements ConvSender {
  private conns = new Map<string, ReconnectingWs>();

  constructor(
    private baseWsUrl: string,
    private onEvent: (convId: string, e: ConvEvent) => void,
    private WsImpl?: typeof WebSocket,
  ) {}

  watch(convId: string): void {
    if (this.conns.has(convId)) return;
    const ws = new ReconnectingWs(
      `${this.baseWsUrl}/ws/orchestrator/${convId}`,
      d => this.onEvent(convId, d as ConvEvent),
      this.WsImpl ? { WebSocketImpl: this.WsImpl } : {},
    );
    this.conns.set(convId, ws);
    ws.start();
  }

  unwatch(convId: string): void {
    this.conns.get(convId)?.close();
    this.conns.delete(convId);
  }

  sendTurn(convId: string, text: string): boolean {
    return this.conns.get(convId)?.send({ type: 'user_turn', text }) ?? false;
  }

  decide(convId: string, card_id: string, decision: 'approve' | 'reject' | 'respond' | 'edit', respond_text?: string, always_allow = false): boolean {
    return this.conns.get(convId)?.send({ type: 'card_decision', card_id, decision, respond_text, always_allow }) ?? false;
  }
}
