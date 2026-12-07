# Video crew (optional)

Ten agents that make short brand videos: brand intake, research, concept, script, sound, motion
graphics, storyboard, AI shots, edit and review. The crew is a separate public project:
https://github.com/Ash-code183/brand-video-crew. Mission Control does not ship a copy of it.

This module is **off by default**. Paid generation costs money. Typical cost: $0 for a
motion-only post, $2–5 for a 15-second post with AI shots, $20–25 for a launch film.

## What setup does

1. It asks. On yes, it clones the crew into `<home>/crews/video` (`git clone --depth 1`).
   A later setup updates the clone (`git pull --ff-only`).
2. It writes `<home>/bin/vk`. Agents find it first on their PATH. It gives `vk` the four media
   keys from your secret store and no other key.
3. It asks again. On yes, it runs the crew's own `install.sh`. That script links the crew's skill
   and agents into `~/.claude`, links `vk` into `~/.local/bin`, asks for your Venice key and
   downloads about 1.5 GB of tools.

In a non-interactive setup, step 3 runs only when `MC_VIDEO_INSTALL=1` is set.

## Keys

| Secret | Scope | Needed | Where to get it |
|---|---|---|---|
| `VENICE_API_KEY` | models | yes | https://venice.ai/settings/api |
| `PEXELS_API_KEY` | tools | no (stock footage) | https://www.pexels.com/api/ |
| `PIXABAY_API_KEY` | tools | no (stock footage) | https://pixabay.com/api/docs/ |
| `GETXAPI_KEY` | tools | no (post metrics fallback) | https://getxapi.com |

Set one: `0to1 secret set VENICE_API_KEY models`.

Note: the crew's `vk` tool also keeps its own key file (`~/.vidkit/.env`, mode 0600). The crew's
installer asks for the Venice key and saves it there. A key in that file wins over the key in the
Mission Control store.

## Roles in the dashboard

The ten agents live in the cloned repo, not in this module folder:
`<home>/crews/video/agents/video-*.md`. The manifest lists them under `homeRoles`
(paths relative to `<home>`), because `roles` paths must be inside the module folder and the
install folder can be read-only. `0to1 start` reads `homeRoles` of every enabled module and adds
the files that exist to the role menu.

The crew's installer also links the same agents into `~/.claude/agents`, so every Claude Code
session can call them as subagents (`subagent_type: "video-producer"`).

## Check and remove

- Check: `0to1 doctor` (it runs `vk doctor` when the crew is installed).
- Remove: delete `<home>/crews/video` and `<home>/bin/vk`, and remove the `video-*` links in
  `~/.claude/agents` and `~/.claude/skills/producing-brand-videos`.

## Licences

The crew is MIT. Its motion tool (Remotion) has its own licence: free for individuals and for
companies with up to 3 employees. Check the crew's README before commercial use.
