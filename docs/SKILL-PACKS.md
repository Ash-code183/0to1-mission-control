# Skill packs

A skill pack is a set of skills, agents or commands that another author made for Claude Code.
A pack teaches your agents a way of working: how to plan, how to review, how to design a page.

Mission Control does not ship these packs. Each pack stays in its author's repository, with its
author's licence. Mission Control downloads a pack from its official source only when you add it.
Every pack is optional.

## The packs

Sources and licences were checked on 2026-12-07.

| Pack | What it gives agents | When to use it | Source | Licence |
|---|---|---|---|---|
| `superpowers` | Agents plan before they code, debug step by step, write tests first and verify before they say "done". | Any coding work. A good first pack. | plugin `superpowers@claude-plugins-official` ([anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)) | MIT |
| `frontend-design` | Agents build web pages that look designed, not generic. | You build UI, landing pages or dashboards. | plugin `frontend-design@claude-plugins-official` ([anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)) | Apache-2.0 |
| `code-review` | A pull request review by several reviewer agents, with weak findings filtered out. | Before you merge a pull request. | plugin `code-review@claude-plugins-official` ([anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)) | Apache-2.0 |
| `commit-commands` | Commands that commit, push and open a pull request in one step. | You want agents to finish git work the same way each time. | plugin `commit-commands@claude-plugins-official` ([anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)) | Apache-2.0 |
| `claude-md-management` | Agents audit and improve the CLAUDE.md files of a project. | Your project instructions are old or too long. | plugin `claude-md-management@claude-plugins-official` ([anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)) | Apache-2.0 |
| `agent-skills` | Engineering skills for each phase: spec, plan, build, test, review, ship. It also adds reviewer agents. | You want one method from idea to release. | plugin `agent-skills@addy-agent-skills` ([addyosmani/agent-skills](https://github.com/addyosmani/agent-skills)) | MIT |
| `gstack` | A large skill set for founders: office hours, plan reviews, QA with a browser, ship and deploy. | You want reviews of a plan from a CEO, design and engineering view, and browser QA. | [garrytan/gstack](https://github.com/garrytan/gstack) at `v1.109.0.0` | MIT |
| `upstash` | Current instructions for Upstash Redis, rate limits, QStash, Vector, Search, Workflow and the Upstash CLI. | Your project uses Upstash. | [upstash/skills](https://github.com/upstash/skills) at `1.0.0` | MIT |
| `reverse-engineer-anything` | A method to find out how an app, a bundle or a binary works without its source. | You study software that you own or may analyze. The skill works best with the "rea-mcp" server. | [morluto/rea](https://github.com/morluto/rea) at `rea-agents-7.0.0` | MIT |
| `impeccable` | One design skill with commands such as polish, audit and critique, and a list of patterns to avoid. | You want a strict design review of frontend work. | [pbakaus/impeccable](https://github.com/pbakaus/impeccable) at `skill-v4.13.2` | Apache-2.0 |
| `layers` | Nine skills that design a product layer by layer: user needs, strategy, concepts, flows, surface. | You design a product or a feature before anyone draws screens. | [jamiemill/layers-skills](https://github.com/jamiemill/layers-skills) at `a201dc8c2011` | MIT |
| `product-management` | Skills for specs, roadmaps, user research summaries and stakeholder updates. | You do product manager work with agents. | plugin `product-management@knowledge-work-plugins` ([anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins)) | Apache-2.0 |
| `claude-seo` | About 29 SEO skills and 20 agents: site audits, technical SEO, schema, content, local and AI search. | You want to audit or grow the search traffic of a site. | [AgriciDaniel/claude-seo](https://github.com/AgriciDaniel/claude-seo) at `v2.7.1` | MIT |
| `last30days` | Research on what people said about a topic in the last 30 days (Reddit, X, YouTube, Hacker News, the web). | You need recent opinion, not old articles. Some sources need their own API keys. | [mvanhorn/last30days-skill](https://github.com/mvanhorn/last30days-skill) at `v4.9.0` | MIT |
| `agent-reach` | Read-only access to many platforms (X, Reddit, YouTube, GitHub, RSS and more) through one skill. | An agent must read content from social platforms or the open web. | [Panniantong/Agent-Reach](https://github.com/Panniantong/Agent-Reach) at `v1.6.1` | MIT |
| `rea-mcp` | Reverse engineering tools for agents: decompilers, bundle readers, runtime inspection. | Only when you do reverse engineering. Its tool list is very large (about 115,000 tokens in every chat). | MCP server (https://github.com/morluto/rea) | MIT |
| `coingecko-mcp` | Crypto prices, market data and DEX pools for agents. Read-only. No key needed for the public plan. | You research crypto markets. It cannot trade. | MCP server (https://docs.coingecko.com) | CoinGecko API terms (hosted service) |

The first three packs are the recommended set. The two MCP servers are never part of a set: you
add each one by name.

Left out on purpose: trading and wallet skills, and WhatsApp skills. Left out for now:
`x-research` (its repository has no licence file).

## Two kinds of pack

| Kind | How it is installed | Where it lives | Version |
|---|---|---|---|
| Plugin | `claude plugin marketplace add <owner/repo>`, then `claude plugin install <plugin>@<marketplace>` | Claude Code keeps it in `~/.claude/plugins` | The marketplace decides. Claude Code updates it. |
| Git | A shallow clone of one tag or commit | `<home>/packs/<id>/`, with links in `~/.claude/skills` and `~/.claude/agents` | Pinned by Mission Control. The commit is compared with the pinned commit before anything is linked. |

Mission Control never runs a script from a pack during the install.

A link never replaces your own work:

- A file or folder of yours with the same name stays. The pack's skill is not linked, and the command says so.
- A link of yours that points somewhere else stays.
- When two packs ship the same skill name, the first pack keeps it.

Mission Control records each link in `<home>/state/packs.json`. `remove` and `update` change only those links.

## Commands

```
0to1 packs list                     every pack, and which ones are installed
0to1 packs info <id>                what it gives, source, licence, size
0to1 packs add <id> [<id> ...]      install packs
0to1 packs remove <id> [<id> ...]   remove what "add" installed
0to1 packs update [<id> ...]        update installed packs (all when you give no id)
```

Add `--json` to `list`, `info`, `add`, `remove` and `update` for output that an agent can read.

During `0to1 setup`, step 8 shows the same list. Type the numbers or ids of the packs you want.
Press Enter for the recommended set. Type `none` for no pack, or `s` to skip the step.
Run the step again at any time with `0to1 connect packs`.

Without a terminal, set `MC_PACKS`:

```
MC_PACKS=superpowers,claude-seo 0to1 setup --yes
MC_PACKS=recommended 0to1 connect packs --from-env
```

`MC_PACKS` installs exactly the ids in the list. `recommended` means the recommended set. `none`
means no pack, and the step counts as done. If one id is unknown, nothing is installed.

### Remove

`0to1 packs remove <id>` deletes the links and the download of a git pack, or uninstalls a plugin.
If you installed a plugin or an MCP server yourself before Mission Control, `remove` leaves it in
Claude Code and removes only its own record.

### Update

- A plugin: Claude Code refreshes the marketplace and updates the plugin.
- A git pack from the list: its version comes with Mission Control. Run `0to1 update`, then `0to1 packs update`.
- Your own git pack: `0to1 packs update <id> --ref <new tag>`.

Agents that are already running keep the old version. New agents use the new one.

### Packs that need one more step

- `gstack` builds its own tools and links its own skills. After the install, run `~/.claude/skills/gstack/setup` once. It needs Bun. If you remove the pack later, delete the links that this script made.
- `agent-reach` calls the `agent-reach` command. Install that command as the project's README says.
- `last30days` and `claude-seo` work better with API keys for some sources. Their own READMEs list the keys.
- `rea-mcp` adds about 115,000 tokens of tool descriptions to every chat. Add it only while you need it.

## Add your own pack

You can add any git repository that holds skills or agents:

```
0to1 packs add --git https://github.com/<owner>/<repo>.git --ref <tag>
```

- `--ref` is required. Give a tag or a full commit id, so the pack stays at one version.
- `--id <name>` sets the pack id. The default is the repository name.
- The command asks "Do you trust this repository?". Without a terminal, add `--yes` to confirm.

Skills and agents are instructions that your agents follow, with your permissions. Mission Control
does not check a repository that you add. Add one only if you trust its author and you read it.

Mission Control links what it finds in the usual places: `skills/<name>/SKILL.md`,
`.claude/skills/<name>/SKILL.md`, a `SKILL.md` at the top of the repository, and `agents/*.md`.
Only `https://` and `git@` URLs work.

## Private mode

Private mode runs chats on your own model key, with its own Claude config. It does not see
`~/.claude`. So a pack is **not** in private mode unless you turn it on, one pack at a time:

```
0to1 packs private <id> on
0to1 packs private <id> off
```

- Only git packs can go into private mode. Plugins and MCP servers live in the normal Claude Code config.
- `gstack` cannot go in: it starts other agents and has its own telemetry setting.
- A pack is still third-party text. In private mode, its skills tell a private model what to do. Some packs call outside services (search APIs, social platforms) with your keys. Read a pack before you turn it on.
- A skill whose `SKILL.md` says `private: false` stays out.
- The list is in the config key `private.packs`. `0to1 packs remove` also takes the pack out of it.

## Where things are

| What | Where |
|---|---|
| Downloads of git packs | `<home>/packs/<id>/` |
| Record of installs and links | `<home>/state/packs.json` |
| Links | `~/.claude/skills/<name>`, `~/.claude/agents/<name>.md` |
| Catalog (ids, sources, pinned versions) | `modules/packs/lib/catalog.mjs` |
