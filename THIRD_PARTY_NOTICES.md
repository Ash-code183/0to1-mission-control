# Third-party notices

0to1 Mission Control includes or builds on the work below. Each project keeps its own licence.

## The dashboard engine

The engine that runs the dashboard, the tasks and the agent terminals is built from an
MIT-licensed open-source project by Shrey Paharia (version 1.6.2 at the time of this release),
with our patches in `engine/patches/`.

- Source we build from: https://github.com/Ash-code183/mc-engine-upstream (a fork of the original)
- Licence: MIT (full text below)

```
MIT License

Copyright (c) 2026 Shrey Paharia

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The engine bundles its own dependencies. Their licences are in the engine's source tree and in
its package manifests.

## Not included, downloaded only when you ask

These are not part of this repository. Setup downloads them only after you say yes.

| Project | Used by | Licence |
|---|---|---|
| Brand Video Crew (https://github.com/Ash-code183/brand-video-crew) | `crews-video` module | MIT. Its motion tool, Remotion, has its own licence (https://www.remotion.dev/docs/license) |
| Playwright and Chromium (https://playwright.dev) | `crews-design` scripts, `tools` module | Apache-2.0 (Playwright); Chromium has its own licences |
| MCP servers for Tavily, Exa and Context7 | `tools` module | See each project |
| Obscura (https://github.com/h4ckf0r0day/obscura), an optional headless browser for agents. Not vendored: `0to1 connect obscura` downloads the pinned release, or its official Docker image | `tools` module, private mode | Apache-2.0 |

### Optional skill packs

`0to1 packs add <id>` installs these from their own sources (a Claude Code plugin marketplace, or a
git repository at a pinned tag or commit). None of them is in this repository. Details: `docs/SKILL-PACKS.md`.

| Project | Pack id | Licence |
|---|---|---|
| Superpowers (https://github.com/obra/superpowers), through the marketplace https://github.com/anthropics/claude-plugins-official | `superpowers` | MIT |
| Claude Code plugins by Anthropic (https://github.com/anthropics/claude-plugins-official) | `frontend-design`, `code-review`, `commit-commands`, `claude-md-management` | Apache-2.0 |
| Agent Skills by Addy Osmani (https://github.com/addyosmani/agent-skills) | `agent-skills` | MIT |
| Knowledge work plugins by Anthropic (https://github.com/anthropics/knowledge-work-plugins) | `product-management` | Apache-2.0 |
| gstack (https://github.com/garrytan/gstack) | `gstack` | MIT |
| Upstash skills (https://github.com/upstash/skills) | `upstash` | MIT |
| REA, Reverse Engineer Anything (https://github.com/morluto/rea) | `reverse-engineer-anything`, `rea-mcp` (npm package `rea-agents`) | MIT. The package bundles tools with their own licences |
| Impeccable (https://github.com/pbakaus/impeccable, https://impeccable.style) | `impeccable` | Apache-2.0 |
| Layers skills (https://github.com/jamiemill/layers-skills) | `layers` | MIT |
| Claude SEO (https://github.com/AgriciDaniel/claude-seo) | `claude-seo` | MIT |
| last30days (https://github.com/mvanhorn/last30days-skill) | `last30days` | MIT |
| Agent Reach (https://github.com/Panniantong/Agent-Reach) | `agent-reach` | MIT |
| CoinGecko MCP server (https://docs.coingecko.com), a hosted service | `coingecko-mcp` | No code is downloaded. The CoinGecko API terms apply |

## Trademarks

Claude and Claude Code are trademarks of Anthropic. Cursor, Telegram, Tailscale, Venice and the
other product names in the docs belong to their owners. 0to1 Mission Control is not affiliated
with them.
