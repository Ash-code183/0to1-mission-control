# Dashboard tour

This page shows every area of the Mission Control dashboard: what it offers and when to use it.
Open the dashboard with `0to1 open`. The default address is `http://127.0.0.1:7777`.

The screenshots come from a clean demo install with demo projects (`acme-web`, `acme-api`).
The dashboard has one theme: dark.

- [The layout](#the-layout)
- [Home](#home) · [Chats](#chats) · [Tasks](#tasks) · [Runs](#runs) · [Reviews](#reviews)
- [Schedules and jobs](#schedules-and-jobs) · [Monitor](#monitor) · [Orchestrator](#orchestrator)
- [Agents and roles](#agents-and-roles) · [Workspaces](#workspaces) · [Settings](#settings)
- [Handoffs card](#handoffs-card) · [Plugin panels](#plugin-panels)
- [From your phone](#from-your-phone) · [From Telegram](#from-telegram)
- [Which area do I use?](#which-area-do-i-use)

## The layout

```
┌───────────────┬──────────────────────────────────────────────┐
│ Navigation    │                                              │
│  Home         │                                              │
│  Tasks        │                                              │
│  Runs         │              the page you opened             │
│  Reviews      │                                              │
│  Settings     │                                              │
│ More ▾        │                                              │
│  Monitor · Workspaces · Orchestrator · Agents · Schedules    │
│ Chats         │                                              │
│  one row per chat                                            │
│ <repo> (n)    │                                              │
│  one row per running task                                    │
└───────────────┴──────────────────────────────────────────────┘
```

- **Navigation** holds the five main pages. **More** opens five more: Monitor, Workspaces,
  Orchestrator, Agents, Schedules.
- **Chats** lists every chat. The `⋯` menu on a row has **Rename…**, **Move to task…**,
  **Close** and **Delete**.
- **Task groups** show one group per repository, with the tasks that are running, starting or
  failed. The `+` on a group starts a new task in that repository. The `⋯` menu on a task has
  **Open**, **Fork into new task**, **Add agent…**, **Rename**, **Done** and **Delete**.
- The arrow next to the logo collapses the sidebar to a rail of icons.
- The dot at the bottom is green when your browser has a connection to the dashboard.
- The browser tab shows a count, for example `(2) Mission Control`, when sessions need you.
- If the dashboard loses its connection for 10 seconds, a banner says "You're offline — reconnecting…".

## Home

![Home: the inbox, activity and the composer](img/home.png)

**What it offers**

- **The inbox.** Sessions that wait for your reply or have a permission question, and sessions
  that failed. Each card has a **Reply →** button. "Inbox zero" means nothing needs you.
- **Activity.** The newest sessions. Click to expand the list. **Mark all read** clears the markers.
- **Search tasks…** at the top right finds a session by title or repository. It also runs
  actions: **New task**, or "Move task: … → Planned". Use the arrow keys and Enter.
- **The composer** at the bottom starts all new work.

**The composer, chip by chip**

| Chip | What it does |
|---|---|
| **+ Add repo or folder** | Pick the repository for a task. Leave it empty for a chat (the tag reads **SCRATCH**) |
| branch, **new worktree**, **+ attach** | Shown after you pick a repository. Choose the base branch, work in a fresh worktree, or attach to a worktree you already have |
| **+ run as agent** | Give the session a role: orchestrator, planner, coder, reviewer, designer, design-reviewer, one of your own agents, or none ([the roles](#run-as-agent-the-core-roles)) |
| **Claude Code ▾** | The coding agent. Claude Code is the default. Cursor is the other choice |
| **Auto ▾** | The model menu (see below) |
| **DRAFT** | Save the task without starting it |

Type what you want in plain words. Press Enter, or click **Start task**. Shift+Enter makes a
new line. The text you typed is kept if you leave the page.

| You chose | You get |
|---|---|
| No repository | A chat |
| A repository, **new worktree** on | A task in its own worktree and branch. Your working copy is not touched |
| A repository, **new worktree** off | A task that works in place, on the branch you picked. The dashboard checks for conflicts first |
| A repository and **+ attach** | A task in a worktree you already have |

**When to use it.** Start here every time. Home answers "what needs me?" and "start something new".

### The model menu

![The model menu open on the composer](img/new-chat-model-picker.png)

Click the model chip to pick the model for this one chat or task.

- **Auto** uses the default of your Claude account.
- **Opus, Sonnet, Haiku, Fable** are Claude models on your Claude plan.
- **Private: …** entries are private models through your own key. They show their price per
  million tokens. A chat on a private model does not use your Claude account, and its folder
  stays private from then on. You need a key first: `0to1 connect venice`.
- Models of other providers that you added (for example with `0to1 connect openrouter`) appear
  in the same list.
- With more than 8 models, a search box appears.

List the same menu in a terminal: `0to1 models`.

## Chats

![The chat list](img/chats.png)

A chat is one agent with no code branch. Use it for questions, research, plans and writing.

**The list** (on a phone: the **Chats** tab; on a desktop: the sidebar, or the address `/chats`)
shows each chat with a status dot: working, needs you, idle or closed. The line under the name
shows the role, if the chat has one. The `⋮` menu has **Rename…**, **Close** and **Delete**.

**To start a chat,** use the composer on Home with no repository.

![A chat: the live terminal of the agent](img/chat.png)

**A chat page is the live terminal of the agent.** You see what Claude Code shows, and you type
into it directly. Claude Code's own slash commands work.

- **Rename.** Click the title. The new name shows in the sidebar and as the Telegram topic title.
- **Close** stops the agent and keeps the chat in the list under "Closed". **Delete** removes it.
- **Move to task…** (sidebar menu) attaches the chat's agent to a task.
- **It comes back.** If the machine restarts, Mission Control starts the terminal of each open
  chat again and resumes the same conversation.
- **Continued chats.** `0to1 import --chats` continues a past Claude Code conversation as a
  dashboard chat. The chat starts in the folder of that conversation and loads its history. It
  is a copy with a new session id; the original is not changed. Details: [IMPORT.md](IMPORT.md#6-continue-a-past-conversation-in-the-dashboard).
- **Memory.** With the memory module on, every chat reads and writes one shared memory, and a
  new chat sees a list of your recent chats.

**When to use it.** Anything that is not a code change in a repository. When a chat turns into
code work, start a task and paste the plan.

## Tasks

![The Tasks board](img/tasks.png)

A task is coding work in one repository. By default it gets its own git worktree and branch.

**The board** has six columns: **Backlog**, **Planned**, **In progress**, **Human review**,
**PR**, **Done**. Drag a card to move it. A move to Planned or Human review asks for a short note.

- **New task** opens the composer on Home.
- **Bulk create** makes many tasks at once: paste one prompt per line, or give a public GitHub
  repository and issue numbers.
- **Needs attention** shows only tasks in Human review or with an error.
- **Search tasks…** and the repository filter narrow the board.
- **Show automated** adds the tasks that schedules made. **Show trash** adds deleted tasks; you
  can restore one before it is removed for good.
- A card shows the repository, the number of agents, how long it has run, and the agent's last step.

### Task detail

![A task: the agent's terminal with its report](img/task-detail.png)

Open a card to see the task. The header shows the title, the mode (`N` = new worktree,
`E` = attached worktree, `Ø` = in place) and the status. Under it: the repository, the branch,
the base and the pull request link when there is one.

| Button | What it does |
|---|---|
| **Review** | Start a review of this task's change (see [Reviews](#reviews)) |
| **Editor** | Open the worktree in your editor (Neovim, VS Code or Cursor; choose in Settings) |
| **Diff** | Show the change |
| **Info** | Show the activity log, linked tickets and hook runs |
| **Done** | Close the task. It asks you to confirm |
| **Resume** | Start a stopped task again |
| **Start** | Start a draft |

**Terminal and agents**

- Each agent of the task has a tab with its live terminal. Type into it at any time.
- The first `+` adds one more agent to the same worktree. The second `+` opens **Add Agent**,
  where you can give the new agent its own prompt.
- The `⋯` menu on an agent tab has **Move to task…**, **Detach to chat** and **Stop agent**.
- **Add terminal** gives you a plain shell in the worktree. **Grid view** shows all agents of
  the task side by side.

### Diff view

![The diff view of a task](img/task-diff.png)

- The file tree on the left shows each changed file with its added and removed lines.
- Tick the box on a file to mark it reviewed. The counter ("0 / 4 reviewed") tracks your progress.
- **Change base…** compares against another branch or commit. You can show the full diff, the
  working tree, one commit, or a range.
- Click a line to write a comment. Comments wait in a queue. **Send N comments to agent**
  gives them to the agent in one message, and the agent fixes them.
- **Comments (N)** opens the list of all comments: all, unresolved, outdated.
- Keys: `j`/`k` next and previous file, `n`/`p` next and previous change, `r` mark reviewed,
  `c` comment, Ctrl+Enter (Cmd+Enter on a Mac) send the queue. The `?` button shows the list.

**When to use Tasks.** Any change to code. One task per goal. Review the diff before you merge:
a worktree protects your working copy, but it is not a sandbox.

## Runs

**Runs** lists every automated run, newest first: the runs of your schedules and jobs, and of other workflows.

- The chips at the top filter by kind.
- Each row shows the kind, what started it (manual, cron, GitHub, retry, review), the result
  (done, blocked, failed) and the time.
- Click a row to read its summary and follow its links.

**When to use it.** To answer "did last night's schedule run, and what did it say?". The ops
module also alerts you when a run is blocked or a scheduled job failed in the last 24 hours.

## Reviews

**Reviews** holds code reviews that an agent prepared for you to check and publish.

- A review starts when you click **Review** on a task.
- The list groups reviews by repository. Each row shows the pull request, a status (reviewing,
  drafts ready, head advanced, published, failed) and the counts of draft, accepted and rejected findings.
- The detail page starts with a walkthrough: what to look at first, linked tickets, changed areas.
- **Findings** is the queue of draft comments. **Accept**, **Reject** or **Edit** each one.
  When you reject a finding, your reason is saved as a learning for later reviews.
- The publish bar sets the verdict (**Comment**, **Approve**, **Request changes**) and
  **Publish review** sends the accepted comments to GitHub.

Nothing goes to GitHub until you click **Publish review**.

**When to use it.** After a task reaches Human review or PR, before you merge.

## Schedules and jobs

![Schedules](img/schedules.png)

A schedule starts an agent, or a script, at set times.

- Each row shows the name, the kind, the repository, the cron time and the last run. The switch
  turns it on and off. **Export** and **Import JSON** move a schedule between machines.
- Open a row to edit it, to **Run now**, and to read its **Run history**.

![The New schedule dialog](img/schedule-new.png)

**New schedule** asks for:

1. **Template.** For example **Custom Prompt** (your own instructions), **Daily Plan**,
   **Weekly Update**, **Overnight Log Summary**, **Doc Drift**, or **Job: run a repo script**.
2. **Name** and **Instructions**.
3. **Repository.**
4. **When.** Hourly, Daily, Weekdays, Weekly, or Custom (a cron line such as `0 7 * * 1-5`),
   with a timezone.
5. **Advanced.** A model and a time limit.

**Jobs.** The template **Job: run a repo script** runs a program from the repository on the
timer, with no agent and no model cost. It runs without a shell, with a minimal environment
and a time limit, and only one run at a time. Its log shows in the run's detail. Use it for
checks and reports that are plain scripts, for example `0to1 memory garden` every night.

**When to use it.** Work that repeats: a morning plan, a weekly update, a nightly check.
Start with one schedule. Each agent run uses your Claude plan.

## Monitor

![Monitor: all running agents](img/monitor.png)

**Monitor** shows the terminal of every running agent on one screen. It refreshes every 5
seconds. The grid grows with the number of agents: 2 columns up to 4 agents, 3 up to 9, then 4.
The terminals are read-only here. Each one shows the task, the agent and whether it is active or idle.

**When to use it.** When several tasks run at once and you want to see who is stuck. Open the
task to type to an agent.

## Orchestrator

The **Orchestrator** is a chat with a coordinating agent. You describe a larger goal. It
plans, creates the tasks, watches the agents and reports back.

- **Conversations** on the left: one per goal. `+` starts a new one.
- The thread shows cards that need your decision: a **plan** to approve or reject, an
  **action** to approve (with "Always allow this"), a **question** to answer.
- A pill shows whether the conversation is live.

**When to use it.** Work that needs more than one task, or work you want split and watched for
you. For one small change, a single task is faster.

## Agents and roles

Two things have similar names.

**Roles** are prompts for a job. You pick one in the composer with **+ run as agent**, for one
chat or task.

| Role | Use it for |
|---|---|
| orchestrator | Split a big goal into tasks, start and watch the agents, merge the results |
| planner | Read the code and write a goal brief with acceptance criteria |
| coder | Build, fix or refactor from a goal brief. It runs the project's checks and shows the output |
| reviewer | Review a branch with seven sub-reviewers and give one verdict |
| designer | Design a product or a flow: every screen and state |
| design-reviewer | Check a design file, or audit a build against the design |
| video crew (optional) | Ten roles that make brand videos |
| your own agents | The agents you chose with `0to1 import --roles` |

The first four are the core roles (the `roles` module). The design and video roles come from
their crew modules. Your own agents come from `~/.claude/agents`: choose them with
`0to1 import --roles`, then run `0to1 restart`. A role of the dashboard keeps its name when one
of yours has the same name. Details: [IMPORT.md](IMPORT.md#4-role-menu).

### Run as agent: the core roles

1. On **Home**, write the goal in the composer.
2. Click **+ run as agent** and pick the role.
3. Click **Start task**.

| You want to | Pick | Where |
|---|---|---|
| Plan a ticket before anyone codes | planner | A chat. It cannot ask you questions; it records each open question with the default it assumed |
| Build, fix or refactor | coder | A task in a repository, from the goal brief |
| Check a branch before you merge | reviewer | A chat or task on that branch. It does not edit code |
| Run a large goal as several tasks | orchestrator | A chat, or the [Orchestrator](#orchestrator) page |

The seven sub-reviewers cover code, security, quality, tests, performance, dependencies and
simplification. The reviewer first reads the project's own rules (`CLAUDE.md`, `AGENTS.md`, lint
and test config), so it works for any language.

The same four roles are Claude Code subagents in any session. Say, for example, "use the
reviewer agent on this branch". More: [the roles module](../modules/roles/README.md).

![The Agents page](img/agents.png)

**Agents** (under **More**) are long-running agents with their own system prompt. **New
agent** asks for a name, the system prompt, and a channel (none, Telegram or Slack). Open an
agent to edit it or to message it in its **Sessions** tab.

**When to use it.** A role fits one chat or task. An agent fits a standing job that you talk
to again and again, for example "release notes writer".

## Workspaces

![Workspaces](img/workspaces.png)

**Workspaces** lists the git worktrees and scratch folders that tasks use: repository, branch,
mode, path, status (in use or available), tasks and last use. Filter by repository and mode.

Open one to start a **New task on this workspace**, or to **Remove workspace** when no task
uses it.

**When to use it.** To clean up old worktrees, and to start a second task on a branch that
already exists.

## Settings

Settings has a menu on the left. The sections:

| Section | What you set |
|---|---|
| **General** | Pop-up notifications for task events; sidebar collapsed by default |
| **Hooks** | Scripts that run on task events: built-in, global and per repository |
| **Repositories** | The repositories the dashboard knows. Per repository: base branch, test, format and lint commands |
| **Reviews** | The learnings that reviews saved, per repository. Delete the wrong ones |
| **Editor** | Neovim, VS Code or Cursor for the **Editor** button |
| **Coding agent** | The default coding agent, and options for Cursor |
| **Agent launch** | Whether agents skip per-action approval, and extra flags for the launch command |
| **Kinds** | The schedule templates. Copy one to make your own |
| **Advanced** | How many terminals stay loaded |
| **Setup** | The engine's own check of its programs and task defaults (base branch, hours before deleted tasks are removed) |
| **Integrations** | Issue trackers (Jira, Linear) and message gateways |

Settings of Mission Control itself (your name, modules, keys, the laptop, Telegram) are not on
this page. Use `0to1 setup`, `0to1 connect` and `0to1 config`: see [CONFIG.md](CONFIG.md).
For per-action approval, use `0to1 config set agents.autonomous true|false`, then `0to1 setup`,
so that every part gets the same value.

Telegram note: use `0to1 connect telegram` for Telegram. Do not also add the same bot token as
a gateway under **Integrations**. One bot token can have one reader only.

### Handoffs card

![Settings: the Handoffs card](img/settings-handoffs.png)

At the end of the Settings page, the card **Handoffs: waiting for you** lists every open
handoff: what the agent needs, why, and the steps. Each command is in its own block, with the
place to run it (server, laptop or browser), so you can select and copy it.

1. Do the steps.
2. Click **Mark handoff done**. Type the file name or the topic.

The same list in a terminal: `0to1 handoff list`. More about handoffs:
[ONBOARDING.md](ONBOARDING.md#what-a-handoff-is).

### Plugin panels

Modules add small parts to the dashboard. They appear in fixed places:

| Part | Where | From |
|---|---|---|
| **Handoffs: waiting for you** and **Mark handoff done** | End of Settings | handoffs module |
| The model menu and chat rename | Composer and chat title | core module |
| **Job: run a repo script** template and the **Job log** panel | Schedules, and a run's detail | core module |
| The chat keeper (no screen: it restarts chat terminals after a reboot) | — | core module |

A module that is off adds nothing. See the list of installed plugins with
`0to1 engine plugins list`.

## From your phone

The dashboard works in a phone browser. Reach it over your private network: see
[Open the dashboard from another device](ONBOARDING.md#open-the-dashboard-from-another-device).

<img src="img/phone-home.png" alt="Home on a phone" width="300"> <img src="img/phone-tasks.png" alt="The Tasks board on a phone" width="300">

On a narrow screen:

- The sidebar becomes a bar at the bottom: **Home, Tasks, Chats, Runs, Reviews, Settings**.
- Monitor, Workspaces, Orchestrator, Agents and Schedules are not in the bar. Open them by
  address, for example `/schedules`.
- The composer and the board stack in one column. Swipe the board sideways to see all columns.
- A chat or task terminal fills the screen and resizes when the keyboard opens.

**When to use it.** To check the inbox, answer a waiting agent, or start a task away from your desk.

## From Telegram

With the Telegram module on (`0to1 connect telegram`), you do not need the browser for daily control:

- Each task, chat and agent has its own topic in your group. The topic name shows the status.
- A pinned **Control** topic has a live board and the `/new` wizard: kind → repository → model → prompt.
- A message in a session topic goes to that session. If the agent is busy, the message waits.
- Approval cards have **Approve**, **Reject** and **Always** buttons.
- `/inbox` lists sessions that need you. `/stop` stops one. `/tasks`, `/chats` and `/status` list things.
- Ops alerts arrive in your DM with the bot.

Commands and roles: [the Telegram module](../modules/telegram/README.md).

## Which area do I use?

| I want to… | Go to |
|---|---|
| See what needs me | Home |
| Ask a question, research, plan | Home → composer with no repository (a chat) |
| Change code | Home → composer with a repository (a task) |
| Talk on a private model | Home → model menu → **Private: …** |
| Review a change | The task → **Diff**, or **Reviews** |
| Watch many agents | Monitor |
| Split a large goal | Orchestrator, or a chat with the planner role |
| Check a branch before I merge | A chat or task with the reviewer role |
| Continue a past Claude Code conversation | `0to1 import --chats`, then the chat in the sidebar |
| Repeat work on a timer | Schedules |
| See what ran overnight | Runs |
| Do what an agent asked of me | Settings → Handoffs card, or `0to1 handoff list` |
| Clean up worktrees | Workspaces |
| Control from the phone | The dashboard over your private network, or Telegram |
