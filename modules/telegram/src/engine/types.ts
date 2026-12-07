export interface OmTask { id: string; title: string; runtime_state: string; workflow_status: string; repo_path: string; tmux_session: string | null; harness_id: string | null }
export interface OmWorker { id: string; task_id: string | null; status: string; label: string; harness_session_id: string | null; harness_id: string; tmux_session: string | null; window_index: number }
export interface OmAgent { id: string; name: string; status: string; session_id: string | null; channel: string | null }
export type ConvEvent =
  | { type: 'message'; role: 'user' | 'assistant'; text: string; id?: string }
  | { type: 'card'; id: string; command: string; args: Record<string, unknown>; tier?: 'ask' | 'always-ask'; kind?: 'action' | 'question'; question?: string }
  | { type: 'status'; status: string }
  | { type: 'tool'; id: string; tool_name: string; input: unknown }
  | { type: 'error'; error: string };
export type OmEvent = { type: string; payload?: Record<string, unknown> };
