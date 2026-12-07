import { homedir } from 'node:os';

export interface Config { token: string; ownerId: number; groupId: number | null; engineUrl: string; engineHome: string; engineBin: string; tmuxSock: string; tmuxBin: string; dbPath: string; claudeProjectsDir: string; editIntervalMs: number; routeLog: string; modelUsageLog: string; routerBin: string }

/**
 * All settings come from the environment. `0to1` users never set these by hand: modules/telegram/run.mjs
 * maps the TELEGRAM_BOT_TOKEN secret and the telegram.* config keys to the MC_* names below.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const token = env.MC_TELEGRAM_TOKEN;
  if (!token) throw new Error('MC_TELEGRAM_TOKEN is required');
  const ownerId = Number(env.MC_TELEGRAM_OWNER_ID);
  if (!env.MC_TELEGRAM_OWNER_ID || !Number.isInteger(ownerId) || ownerId <= 0) throw new Error('MC_TELEGRAM_OWNER_ID is required (your numeric Telegram user id)');
  const home = env.HOME ?? homedir();
  const mcHome = env.MC_HOME ?? `${home}/.0to1`;
  const engineHome = env.MC_ENGINE_HOME ?? `${mcHome}/engine`;
  return {
    token,
    ownerId,
    groupId: env.MC_TELEGRAM_GROUP_ID ? Number(env.MC_TELEGRAM_GROUP_ID) : null,
    engineUrl: env.MC_ENGINE_URL ?? 'http://127.0.0.1:7777',
    engineHome,
    engineBin: env.MC_ENGINE_BIN ?? 'mc-engine',
    tmuxSock: env.MC_TMUX_SOCK ?? `${engineHome}/run/tmux.sock`,
    tmuxBin: env.MC_TELEGRAM_TMUX_BIN ?? 'tmux',
    dbPath: env.MC_TELEGRAM_DB ?? `${mcHome}/state/telegram.db`,
    claudeProjectsDir: `${env.CLAUDE_CONFIG_DIR ?? `${home}/.claude`}/projects`,
    editIntervalMs: Number(env.MC_TELEGRAM_EDIT_INTERVAL_MS ?? 3000),
    routeLog: env.MC_TELEGRAM_ROUTE_LOG ?? `${mcHome}/logs/route.log`,
    modelUsageLog: env.MC_TELEGRAM_MODEL_USAGE_LOG ?? `${mcHome}/logs/model-usage.log`,
    routerBin: env.MC_ROUTER_BIN ?? 'mc-route',
  };
}
