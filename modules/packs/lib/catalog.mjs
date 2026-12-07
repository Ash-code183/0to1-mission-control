// The skill pack catalog. Pure data: nothing here is downloaded or vendored.
// Every source was checked against the GitHub API on VERIFIED (repository exists, licence, tag → commit).
//
// type 'plugin'  a Claude Code plugin. Installed with `claude plugin install <plugin>@<marketplace>`.
//                The marketplace decides the version; Claude Code keeps it in ~/.claude/plugins.
// type 'git'     a repository. Cloned at a pinned tag (or commit) into <home>/packs/<id>/, and the
//                commit is compared with `sha` before anything is linked into ~/.claude.
// type 'mcp'     an optional MCP server from modules/tools/servers.mjs (OPTIONAL_SERVERS).
//
// links (git only): what to link into ~/.claude. A string is a glob relative to the repository
// ("skills/*", "agents/*.md"); { path, as } links one folder under another name.
// private: true = the pack may be added to private mode (`0to1 packs private <id> on`). It is never
// added without that command. Plugins and MCP servers live in the normal Claude Code config, so
// private mode cannot use them.
export const VERIFIED = '2026-12-07';

const OFFICIAL = { marketplace: 'claude-plugins-official', repo: 'anthropics/claude-plugins-official' };
const plugin = (source, name) => ({ ...source, plugin: name });
const gh = (repo) => `https://github.com/${repo}.git`;

export const GROUPS = [
  { id: 'recommended', title: 'Recommended' },
  { id: 'engineering', title: 'Engineering' },
  { id: 'design', title: 'Design and product' },
  { id: 'research', title: 'Research and growth' },
  { id: 'mcp', title: 'Extra MCP servers' },
];

export const CATALOG = [
  // ── recommended ─────────────────────────────────────────────────────────────
  { id: 'superpowers', title: 'Superpowers', type: 'plugin', group: 'recommended', recommended: true, private: false,
    gives: 'Agents plan before they code, debug step by step, write tests first and verify before they say "done".',
    when: 'Any coding work. A good first pack.',
    source: plugin(OFFICIAL, 'superpowers'), homepage: 'https://github.com/obra/superpowers', license: 'MIT', size: 'small (about 9 MB)' },
  { id: 'frontend-design', title: 'Frontend design', type: 'plugin', group: 'recommended', recommended: true, private: false,
    gives: 'Agents build web pages that look designed, not generic.',
    when: 'You build UI, landing pages or dashboards.',
    source: plugin(OFFICIAL, 'frontend-design'), homepage: 'https://github.com/anthropics/claude-plugins-official', license: 'Apache-2.0', size: 'small' },
  { id: 'code-review', title: 'Code review', type: 'plugin', group: 'recommended', recommended: true, private: false,
    gives: 'A pull request review by several reviewer agents, with weak findings filtered out.',
    when: 'Before you merge a pull request.',
    source: plugin(OFFICIAL, 'code-review'), homepage: 'https://github.com/anthropics/claude-plugins-official', license: 'Apache-2.0', size: 'small' },

  // ── engineering ─────────────────────────────────────────────────────────────
  { id: 'commit-commands', title: 'Commit commands', type: 'plugin', group: 'engineering', recommended: false, private: false,
    gives: 'Commands that commit, push and open a pull request in one step.',
    when: 'You want agents to finish git work the same way each time.',
    source: plugin(OFFICIAL, 'commit-commands'), homepage: 'https://github.com/anthropics/claude-plugins-official', license: 'Apache-2.0', size: 'small' },
  { id: 'claude-md-management', title: 'CLAUDE.md management', type: 'plugin', group: 'engineering', recommended: false, private: false,
    gives: 'Agents audit and improve the CLAUDE.md files of a project.',
    when: 'Your project instructions are old or too long.',
    source: plugin(OFFICIAL, 'claude-md-management'), homepage: 'https://github.com/anthropics/claude-plugins-official', license: 'Apache-2.0', size: 'small' },
  { id: 'agent-skills', title: 'Agent Skills (Addy Osmani)', type: 'plugin', group: 'engineering', recommended: false, private: false,
    gives: 'Engineering skills for each phase: spec, plan, build, test, review, ship. It also adds reviewer agents.',
    when: 'You want one method from idea to release.',
    source: { marketplace: 'addy-agent-skills', repo: 'addyosmani/agent-skills', plugin: 'agent-skills' },
    homepage: 'https://github.com/addyosmani/agent-skills', license: 'MIT', size: 'small (about 3 MB)' },
  { id: 'gstack', title: 'gstack', type: 'git', group: 'engineering', recommended: false, private: false,
    gives: 'A large skill set for founders: office hours, plan reviews, QA with a browser, ship and deploy.',
    when: 'You want reviews of a plan from a CEO, design and engineering view, and browser QA.',
    source: { url: gh('garrytan/gstack'), ref: 'v1.109.0.0', sha: '5a0f2a3f69db9f9da6bdc092d9631d7f2afbcd1b' },
    links: { skills: [{ path: '.', as: 'gstack' }] },
    after: ['gstack builds its own tools and links its skills. Run its setup once (it needs Bun): ~/.claude/skills/gstack/setup'],
    homepage: 'https://github.com/garrytan/gstack', license: 'MIT', size: 'large download' },
  { id: 'upstash', title: 'Upstash skills', type: 'git', group: 'engineering', recommended: false, private: true,
    gives: 'Current instructions for Upstash Redis, rate limits, QStash, Vector, Search, Workflow and the Upstash CLI.',
    when: 'Your project uses Upstash.',
    source: { url: gh('upstash/skills'), ref: '1.0.0', sha: 'f7ad88b9aaabaaca97feef5ef7e29f00be34d6fa' },
    links: { skills: ['skills/*'] },
    homepage: 'https://github.com/upstash/skills', license: 'MIT', size: 'small (about 1 MB)' },
  { id: 'reverse-engineer-anything', title: 'Reverse Engineer Anything (skill)', type: 'git', group: 'engineering', recommended: false, private: true,
    gives: 'A method to find out how an app, a bundle or a binary works without its source.',
    when: 'You study software that you own or may analyze. The skill works best with the "rea-mcp" server.',
    source: { url: gh('morluto/rea'), ref: 'rea-agents-7.0.0', sha: 'fc6867c5145d81031fe7637a56b75e4b720f20c9', sparse: ['.agents/skills/reverse-engineer-anything'] },
    links: { skills: ['.agents/skills/reverse-engineer-anything'] },
    homepage: 'https://github.com/morluto/rea', license: 'MIT', size: 'small (only the skill folder is downloaded)' },

  // ── design and product ──────────────────────────────────────────────────────
  { id: 'impeccable', title: 'Impeccable', type: 'git', group: 'design', recommended: false, private: true,
    gives: 'One design skill with commands such as polish, audit and critique, and a list of patterns to avoid.',
    when: 'You want a strict design review of frontend work.',
    source: { url: gh('pbakaus/impeccable'), ref: 'skill-v4.13.2', sha: '179c3919db60d1b097268e241c96cd198698a929', sparse: ['plugin'] },
    links: { skills: ['plugin/skills/*'] },
    homepage: 'https://impeccable.style', license: 'Apache-2.0', size: 'small (only the plugin folder is downloaded)' },
  { id: 'layers', title: 'Layers product design skills', type: 'git', group: 'design', recommended: false, private: true,
    gives: 'Nine skills that design a product layer by layer: user needs, strategy, concepts, flows, surface.',
    when: 'You design a product or a feature before anyone draws screens.',
    source: { url: gh('jamiemill/layers-skills'), ref: 'a201dc8c2011940b9d93934abb0f40c3b226c7ca', sha: 'a201dc8c2011940b9d93934abb0f40c3b226c7ca' },
    links: { skills: ['skills/*'] },
    homepage: 'https://github.com/jamiemill/layers-skills', license: 'MIT', size: 'small (under 1 MB)' },
  { id: 'product-management', title: 'Product management', type: 'plugin', group: 'design', recommended: false, private: false,
    gives: 'Skills for specs, roadmaps, user research summaries and stakeholder updates.',
    when: 'You do product manager work with agents.',
    source: { marketplace: 'knowledge-work-plugins', repo: 'anthropics/knowledge-work-plugins', plugin: 'product-management' },
    homepage: 'https://github.com/anthropics/knowledge-work-plugins', license: 'Apache-2.0', size: 'small' },

  // ── research and growth ─────────────────────────────────────────────────────
  { id: 'claude-seo', title: 'Claude SEO', type: 'git', group: 'research', recommended: false, private: true,
    gives: 'About 29 SEO skills and 20 agents: site audits, technical SEO, schema, content, local and AI search.',
    when: 'You want to audit or grow the search traffic of a site.',
    source: { url: gh('AgriciDaniel/claude-seo'), ref: 'v2.7.1', sha: 'f317970ffd379e0ace12876190f6d08695323f64' },
    links: { skills: ['skills/*'], agents: ['agents/*.md'] },
    homepage: 'https://github.com/AgriciDaniel/claude-seo', license: 'MIT', size: 'medium (about 12 MB)' },
  { id: 'last30days', title: 'last30days', type: 'git', group: 'research', recommended: false, private: true,
    gives: 'Research on what people said about a topic in the last 30 days (Reddit, X, YouTube, Hacker News, the web).',
    when: 'You need recent opinion, not old articles. Some sources need their own API keys.',
    source: { url: gh('mvanhorn/last30days-skill'), ref: 'v4.9.0', sha: '9549d211bc68559e42d29463c6febee29d57a193' },
    links: { skills: ['skills/*'] },
    homepage: 'https://github.com/mvanhorn/last30days-skill', license: 'MIT', size: 'medium' },
  { id: 'agent-reach', title: 'Agent Reach', type: 'git', group: 'research', recommended: false, private: true,
    gives: 'Read-only access to many platforms (X, Reddit, YouTube, GitHub, RSS and more) through one skill.',
    when: 'An agent must read content from social platforms or the open web.',
    source: { url: gh('Panniantong/Agent-Reach'), ref: 'v1.6.1', sha: '7a38047acf26a729cbb27851e3cb81639da86b29', sparse: ['agent_reach/skill'] },
    links: { skills: [{ path: 'agent_reach/skill', as: 'agent-reach' }] },
    after: ['The skill calls the agent-reach command. Install it as its README says: https://github.com/Panniantong/Agent-Reach'],
    homepage: 'https://github.com/Panniantong/Agent-Reach', license: 'MIT', size: 'small (only the skill folder is downloaded)' },

  // ── extra MCP servers (never part of a default set) ─────────────────────────
  { id: 'rea-mcp', title: 'REA tools (MCP server)', type: 'mcp', group: 'mcp', recommended: false, private: false,
    gives: 'Reverse engineering tools for agents: decompilers, bundle readers, runtime inspection.',
    when: 'Only when you do reverse engineering. Its tool list is very large (about 115,000 tokens in every chat).',
    source: { server: 'rea' }, homepage: 'https://github.com/morluto/rea', license: 'MIT', size: 'large (npm package, started with npx)',
    warn: 'This server adds about 115,000 tokens of tool descriptions to every chat. Remove it when you do not need it.' },
  { id: 'coingecko-mcp', title: 'CoinGecko market data (MCP server)', type: 'mcp', group: 'mcp', recommended: false, private: false,
    gives: 'Crypto prices, market data and DEX pools for agents. Read-only. No key needed for the public plan.',
    when: 'You research crypto markets. It cannot trade.',
    source: { server: 'coingecko' }, homepage: 'https://docs.coingecko.com', license: 'LicenseRef-CoinGecko-API-Terms', size: 'none (a hosted service)' },
];

/** Packs we looked at and left out, with the reason. Shown by `0to1 packs list --dropped` and in the docs. */
export const DROPPED = [
  { id: 'x-research', source: 'https://github.com/rohunvora/x-research-skill', reason: 'the repository has no licence file' },
];

export const byId = (id) => CATALOG.find((p) => p.id === id) ?? null;
export const recommendedIds = () => CATALOG.filter((p) => p.recommended).map((p) => p.id);

/** The catalog in display order: [{ group, packs }] with empty groups left out. */
export function grouped(catalog = CATALOG) {
  return GROUPS.map((g) => ({ group: g, packs: catalog.filter((p) => p.group === g.id) })).filter((g) => g.packs.length);
}

/** One line for a source: "plugin superpowers@claude-plugins-official" / "github.com/x/y @ v1". */
export function sourceText(pack) {
  const s = pack.source ?? {};
  if (pack.type === 'plugin') return `plugin ${s.plugin}@${s.marketplace} (${s.repo})`;
  if (pack.type === 'git') return `${String(s.url).replace(/^https:\/\//, '').replace(/\.git$/, '')} @ ${/^[0-9a-f]{40}$/.test(s.ref) ? s.ref.slice(0, 12) : s.ref}`;
  return `MCP server "${s.server}"`;
}
