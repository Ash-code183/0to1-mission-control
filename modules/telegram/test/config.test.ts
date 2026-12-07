import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config.js';
const base = { MC_TELEGRAM_TOKEN: 't', MC_TELEGRAM_OWNER_ID: '42' };
describe('loadConfig', () => {
  it('requires the bot token', () => {
    expect(() => loadConfig({})).toThrow(/MC_TELEGRAM_TOKEN/);
  });
  it('requires the owner id: there is no built-in default', () => {
    expect(() => loadConfig({ MC_TELEGRAM_TOKEN: 't' })).toThrow(/MC_TELEGRAM_OWNER_ID/);
    expect(() => loadConfig({ MC_TELEGRAM_TOKEN: 't', MC_TELEGRAM_OWNER_ID: 'abc' })).toThrow(/MC_TELEGRAM_OWNER_ID/);
    expect(() => loadConfig({ MC_TELEGRAM_TOKEN: 't', MC_TELEGRAM_OWNER_ID: '0' })).toThrow(/MC_TELEGRAM_OWNER_ID/);
  });
  it('applies defaults under the Mission Control home', () => {
    const c = loadConfig({ ...base, HOME: '/srv/u' });
    expect(c.ownerId).toBe(42);
    expect(c.engineUrl).toBe('http://127.0.0.1:7777');
    expect(c.engineHome).toBe('/srv/u/.0to1/engine');
    expect(c.engineBin).toBe('mc-engine');
    expect(c.tmuxSock).toBe('/srv/u/.0to1/engine/data/run/tmux.sock');
    expect(c.dbPath).toBe('/srv/u/.0to1/state/telegram.db');
    expect(c.claudeProjectsDir).toBe('/srv/u/.claude/projects');
    expect(c.groupId).toBeNull();
    expect(c.editIntervalMs).toBe(3000);
    expect(c.routeLog).toBe('/srv/u/.0to1/logs/route.log');
    expect(c.modelUsageLog).toBe('/srv/u/.0to1/logs/model-usage.log');
    expect(c.routerBin).toBe('mc-route');
  });
  it('MC_HOME, MC_ENGINE_HOME and CLAUDE_CONFIG_DIR move the defaults', () => {
    const c = loadConfig({ ...base, HOME: '/h', MC_HOME: '/data/mc', CLAUDE_CONFIG_DIR: '/data/claude' });
    expect(c.engineHome).toBe('/data/mc/engine');
    expect(c.dbPath).toBe('/data/mc/state/telegram.db');
    expect(c.claudeProjectsDir).toBe('/data/claude/projects');
    expect(loadConfig({ ...base, HOME: '/h', MC_ENGINE_HOME: '/e' }).tmuxSock).toBe('/e/data/run/tmux.sock');
  });
  it('MC_TELEGRAM_ROUTE_LOG and MC_ROUTER_BIN override the router defaults', () => {
    const c = loadConfig({ ...base, HOME: '/h', MC_TELEGRAM_ROUTE_LOG: '/var/log/route.log', MC_ROUTER_BIN: '/opt/bin/mc-route' });
    expect(c.routeLog).toBe('/var/log/route.log');
    expect(c.routerBin).toBe('/opt/bin/mc-route');
  });
  it('parses group id', () => {
    expect(loadConfig({ ...base, HOME: '/h', MC_TELEGRAM_GROUP_ID: '-1001234' }).groupId).toBe(-1001234);
  });
});
