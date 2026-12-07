// The MCP servers this module registers with Claude Code. Pure data and pure helpers.
import fs from 'node:fs';
import path from 'node:path';

/** key: the tools secret a server needs (none = works without a key). */
export const SERVERS = [
  { name: 'tavily', title: 'Tavily web search', pkg: 'tavily-mcp@0.2.22', args: [], key: 'TAVILY_API_KEY' },
  { name: 'exa', title: 'Exa semantic search', pkg: 'exa-mcp-server@3.4.1', args: [], key: 'EXA_API_KEY' },
  { name: 'context7', title: 'Context7 library docs', pkg: '@upstash/context7-mcp@latest', args: [] },
  { name: 'playwright', title: 'Playwright browser', pkg: '@playwright/mcp@latest', args: ['--headless', '--isolated'] },
  // bin: a program in <home>/bin installed by `0to1 connect obscura` (not an npm package).
  // privateBin: what private mode runs instead (routes traffic through its egress guard / blocks hosts).
  { name: 'obscura', title: 'Obscura fast browser', bin: 'obscura', privateBin: 'obscura-private', args: ['mcp'] },
];

/**
 * Optional servers. `optIn: true`: setup never registers them. A user adds one by name with
 * `0to1 packs add <pack>` (see modules/packs). They are not part of SERVERS, so private mode does
 * not get them either.
 *   rea        pinned npm package, started with npx (same command as its own plugin manifest: `rea-agents mcp`).
 *              Its tool descriptions are very large (about 115,000 tokens in every chat).
 *   coingecko  the hosted, keyless CoinGecko MCP endpoint (read-only market data).
 */
export const OPTIONAL_SERVERS = [
  { name: 'rea', title: 'REA reverse engineering tools', pkg: 'rea-agents@7.0.0', args: ['mcp'], optIn: true, private: false, promptTokens: 115000 },
  { name: 'coingecko', title: 'CoinGecko market data', url: 'https://mcp.api.coingecko.com/mcp', transport: 'http', optIn: true, private: false },
];

export const findOptional = (name) => OPTIONAL_SERVERS.find((s) => s.name === name) ?? null;

/** Arguments for `claude`: register one optional server for the user. No key is involved. */
export function optionalAddArgs(server) {
  if (server.url) return ['mcp', 'add', '--scope', 'user', '--transport', server.transport || 'http', server.name, server.url];
  return ['mcp', 'add', '--scope', 'user', server.name, '--', 'npx', '-y', server.pkg, ...(server.args ?? [])];
}

/** A bin server is usable only once its program is installed in <home>/bin. */
export const binInstalled = (server, home) => !server.bin || fs.existsSync(path.join(home, 'bin', server.bin));

export const cliPath = (app) => path.join(app, 'cli', 'bin', '0to1.mjs');

/**
 * Arguments for `claude`: register one server for the user. The server starts through
 * `0to1 with-tools`, so the key stays in the secret store and never enters Claude's config file.
 */
export function mcpAddArgs(server, { app, home }) {
  if (server.bin) return ['mcp', 'add', '--scope', 'user', server.name, '--', path.join(home, 'bin', server.bin), ...server.args];
  return ['mcp', 'add', '--scope', 'user', server.name, '-e', `MC_HOME=${home}`, '--', cliPath(app), 'with-tools', 'npx', '-y', server.pkg, ...server.args];
}

/** Server names in the output of `claude mcp list` ("name: command - status" lines). */
export function parseMcpList(stdout) {
  const names = new Set();
  for (const line of String(stdout).split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9][A-Za-z0-9_.:-]*):\s+\S/.exec(line);
    if (m && !/^https?$/i.test(m[1])) names.add(m[1]);
  }
  return names;
}

/** Servers that can run now: no key needed, or the key is stored. */
export function eligible(hasSecret, { home } = {}) {
  return SERVERS.filter((s) => (!s.key || hasSecret(s.key)) && (!s.bin || (home && binInstalled(s, home))));
}
