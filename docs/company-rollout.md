# Company rollout plan

Status: planning. Nothing here is built yet unless it says so. Last updated 2026-12-21.

## Goal

Every person in the company (about 15) gets their own will-bot, staffed with agents for their role: marketers get marketing agents, salespeople get sales and outreach agents. William creates every agent, writes the playbooks and builds the skills. Users can't create agents. Each user arranges their own org chart from the agents they're given. Agents improve from user feedback and weekly reviews, and William approves every playbook change.

## Decisions so far

| Topic | Decision |
|---|---|
| Who creates agents | William only. Users get no Dr Egg and can't edit playbooks. |
| Playbooks | Markdown files William writes. No in-app playbook editor. |
| Feedback | William sees users' corrections and reviews in full. Users must be told this. |
| Where it runs for the pilot | Locally, on each person's laptop. |
| Claude access | Each person's own Claude Team seat (local install). Confirm with the Anthropic account contact. |
| Data | Google Drive is the vault. Agents read freely; every write needs the user's approval. |
| Operating systems | Mac and Windows, as two installers built from one codebase. |
| Code signing | Not for the pilot. Sign before the company-wide rollout. |
| Auto-update | Build it for the pilot (design below). |
| Rollout | Pilot with 3–5 people first. |

## Architecture

```
                 ┌──────────────────────────────┐
                 │  HQ (William)                │
                 │  • role packs (git): agents, │
                 │    playbooks, skills, tests  │
                 │  • who has which pack        │
                 │  • improvement inbox         │
                 └──────┬───────────────▲───────┘
            publish v4  │               │ corrections, reviews,
                        ▼               │ test results
   ┌───────────┐ ┌───────────┐ ┌───────────┐
   │ Sarah's   │ │ Mike's    │ │ ... ×15   │
   │ will-bot  │ │ will-bot  │ │           │
   │ (sales)   │ │ (mktg)    │ │           │
   └───────────┘ └───────────┘ └───────────┘
```

### Role packs

A role pack bundles everything one role needs, versioned in git:

- agents: name, job, model settings
- playbooks: `SKILL.md` and `playbooks/*.md`
- skills and MCP connectors the agents use
- starter tests
- routines, including the weekly review
- team links: the Drive folders and sheets the playbooks name, set per team so one pack works for everyone in that role

### HQ

A small central service William runs. It holds the role packs, records who has which pack, publishes new versions, and collects every user's corrections, weekly reviews and test results into one inbox grouped by agent. When several users correct the same agent the same way, William fixes one playbook and publishes it to everyone with that pack. Before publishing, the edit runs against every user's saved tests for that agent.

### Each user's will-bot

- Installs the packs assigned to it and updates when William publishes.
- Runs in a locked user mode: users arrange the org chart and give feedback, but can't create agents or edit playbooks.
- Sends corrections, weekly reviews and test results to HQ.

### The learning loop

This already works for one user (see the guide's "Corrections and reviews" section). For the company, the corrections and suggested edits flow to William's HQ inbox instead of staying on the laptop:

1. The user corrects an agent. It logs the correction and saves it as a test.
2. The weekly review runs the tests, collects corrections and suggests playbook edits.
3. William edits the playbook in the role pack.
4. The edit runs against all users' tests for that agent.
5. William publishes, and every user with that pack gets it.

## Adding a new agent

Users can't create agents. The New employee button in the sidebar is hidden (`SHOW_NEW_EMPLOYEE` in `src/app/ui/Roster.tsx`). Dr Egg's hire tool still works for an employee whose Can hire setting is on.

### With HQ

1. **The user asks.** A Request an agent button in their will-bot sends what they need to William's HQ inbox, or they ask him directly.
2. **William builds it once** in the catalog repo: an agent folder with its name and job, playbooks, skills, starter tests and routines (including the weekly review).
3. **William decides who gets it:**
   - everyone in a role, by adding it to the role pack (for example "Sales pack v5 now includes Call Prep")
   - one person, by assigning it to them directly
4. **William publishes.** The user's will-bot installs the agent and shows "New: Call Prep, added by William". Its playbooks, tests and review routine come with it, so it joins the learning loop on day one.
5. **The user places it** in their org chart.

Later updates to that agent's playbooks reach everyone who has it the same way.

### Before HQ

There is no way to push an agent to someone else's will-bot. On their machine, William would:

1. Create the agent (API, Dr Egg, or with the New employee button switched back on).
2. Copy its playbooks into `.claude/skills/playbooks/` in its working folder.
3. Add its tests and the weekly review routine.

A middle step, if needed before HQ: an `install-agent` command that takes an agent folder from the repo and sets up the agent, playbooks, tests and routine in one go. It becomes the first piece of the role-pack installer.

## Google Drive as the vault

- Each user connects their own Google account once. Agents see exactly what that user can see in Drive.
- Reading and searching need no approval.
- Every write shows an approval card first: creating, editing, moving or deleting a file. Drive writes are never auto-approved, whatever the permission mode says. A routine that wants to write while the user is away leaves the write waiting as a Needs-you card.
- Agents never change sharing. Users do that in Drive.
- Agent output goes to an "Agent outputs" folder per person or a shared drive per team.
- The Google Workspace admin registers one internal OAuth app for the company domain.
- Agents running on an API key or Bedrock can't use claude.ai's Google connector, so hosted will-bots need their own Google MCP server per user. Local installs on a Team seat can use the user's own connectors.
- Risks:
  - Prompt injection through shared documents, so keep approval cards on for anything outward-facing.
  - Drive content in corrections reaches William's inbox.
  - Google's per-user rate limits, so routines should read specific folders, not crawl all of Drive.

## Claude access

The Agent SDK docs say: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products" (code.claude.com/docs/en/agent-sdk/overview). They point to API keys, Bedrock or Vertex instead.

- **Local install on the user's own Team seat:** closest to allowed. It amounts to each person running Claude Code for their own work, which is how will-bot runs today. Confirm with the Anthropic account contact.
- **Hosted service signing users in with claude.ai:** what the note restricts. Needs Anthropic's approval.
- **Hosted on an API key or Bedrock:** allowed. Billed per token, on top of the Team plan.
- **Seat limits:** local agents share the person's 5-hour and weekly limits with their own Claude use. Heavy routines can rate-limit someone.

## Hosting

**Pilot: local.** Costs nothing beyond the Team seats and is closest to how will-bot runs today. Routines only run while the laptop is awake. will-bot keeps a Mac awake while plugged in, but a closed laptop runs nothing.

**Later, if people need agents running while they're offline: AWS.**

- One isolated ECS Fargate container per person, with EFS storage.
- A load balancer with Cognito sign-in.
- Secrets Manager for per-user tokens.
- Claude through Bedrock or an API key.
- Per-person budgets.

Infrastructure is roughly $600–1,000 a month for 15 people, plus Claude usage. Hostinger only suits HQ or a small pilot, on its VPS plans; shared hosting can't run long-lived processes.

Security if hosted:

- real sign-in in front of the app
- block the instance metadata endpoint from agents
- an IAM role with near-zero permissions
- encrypted disks
- secrets per user
- spend caps
- approval cards for outward actions

## Mac and Windows

The core already runs on both: the Next.js app, the Agent SDK and Claude Code, Playwright and git. Claude Code on Windows needs Git for Windows.

Mac-only pieces to replace for Windows:

| Mac piece | File | Windows replacement |
|---|---|---|
| Background service (LaunchAgent) | `scripts/background.sh` | Startup task or service |
| Notifications (Swift notifier) | `src/lib/macNotify.ts`, `scripts/notifier/` | Windows toast notifications |
| Keep awake (`caffeinate`) | `src/lib/keepAwake.ts` | `SetThreadExecutionState` or `powercfg` |
| Away check (`ioreg`) | `src/lib/away.ts` | Windows idle-time API |
| Folder picker (`osascript`) | `src/lib/picker.ts` | Windows folder dialog, or a browser-side picker |
| Name check for `osascript` | `src/lib/names.ts` | Not needed |

Known Windows bug: saved tests detect playbooks by the path `/.claude/skills/playbooks/playbooks/` in `src/lib/evals.ts`. Windows paths use backslashes, so every routing check would fail. Normalise separators before matching.

The port is a few days of work plus testing on a real Windows machine or VM.

## Installers

One codebase, two downloads, built with Electron Builder or Tauri:

- **Mac:** a `.dmg`.
- **Windows:** an `.exe` or `.msi`, with a check for Git for Windows.

GitHub Actions builds each on its own runner per release. A download page offers "Download for Mac" and "Download for Windows". First-run setup: sign in to Claude, connect Google, pick a role. Packaging is about 1–2 weeks.

### Code signing

Not for the pilot. Without it:

- **Mac:** blocks the first launch. The user opens it once, then goes to System Settings → Privacy & Security → Open Anyway. Mac auto-update in Electron requires a signed app.
- **Windows:** SmartScreen shows "Windows protected your PC". The user clicks More info → Run anyway. Company antivirus may flag an unsigned app that runs shell commands.

Ways around it for the pilot: a one-page install guide with screenshots, or IT deploying it through device management (Jamf, Intune, Kandji) if laptops are managed. For the rollout, sign it: Apple Developer is $99 a year, and Azure Trusted Signing is about $10 a month.

## Installing today

Today will-bot is a developer install (Mac). Requirements:

- Node.js and git
- Claude Code signed in with the user's Team seat
- read access to the GitHub repo

```bash
npm install -g @anthropic-ai/claude-code
claude                                   # then /login with the Team seat
git clone https://github.com/Will-Khuu/willbot.git will-bot
cd will-bot && npm install
npm run background -- install            # start now and at every login
```

Then open http://127.0.0.1:3000. `ANTHROPIC_API_KEY` must not be set.

A new install gets the default starter team and an empty handbook. There are no role packs, and Dr Egg lets the user hire agents.

## Updating today

```bash
git pull
npm install
npm run background -- restart
```

Everything in the data folder survives. The restart stops any employee mid-task; chats are kept and the next message continues. Problems:

- `git pull` conflicts if the user edited code.
- Users forget to restart.
- Nothing tells them an update exists.

Cheap fixes before the pilot: an `npm run update` command, and an "Update available" notice in the sidebar.

## Auto-update (build for the pilot)

Design. It uses the existing background service, not a packaged app:

1. **Release on purpose.** will-bot follows a `release` branch or version tags, not `main`. Shipping means moving `release` forward.
2. **Check hourly** whether `release` moved.
3. **Build beside the running version.** Each version goes in its own folder (`releases/<version>`): download, `npm ci`, build. The running app is untouched. A failed build changes nothing and is logged.
4. **Switch when idle.** Wait until no employee is mid-task and no routine is due, point `current` at the new version, and restart.
5. **Roll back automatically** to the previous version if the new one fails to start.
6. **Tell the user** with a sidebar note: "Updated to v1.4: what's new".

Prerequisites:

- Data folder outside the code folder: done. New installs use `~/will-bot-data`, set as `WILLBOT_DATA` in the background service, and every version shares it. An install that already has `data/` in its code folder keeps it there, because Claude Code ties each conversation to its folder path.
- Each install needs read access to the repo: a read-only deploy key for a private repo, or a public release location.

Security: whoever can push to `release` runs code on every laptop. Protect the branch so only William can push, consider signed release tags that the updater verifies, and keep access keys read-only.

Effort: about a day, including a forced-failure test that proves the rollback. The packaged app's updater replaces it later; the release branch and the separate data folder carry over.

## Phases

| Phase | Work | Result |
|---|---|---|
| 0. Decide | Confirm Claude access with Anthropic; pick the pilot team and role; confirm the Google Workspace admin and whether IT manages laptops | Green light and scope |
| 1. Role packs | Pack format (including team links); turn Steve and Research Bot into packs; write the pilot role's pack with William; locked user mode | Packs install into a will-bot locally |
| 2. HQ | Catalog, assignments, publish and update, improvement inbox with cross-user view | The company learning loop works locally |
| 3. Pilot readiness | Drive vault rule (read freely, approve writes); separate data folder (done); auto-update; install guide | Ready to install on pilot laptops |
| 4. Pilot | 3–5 people for 2–4 weeks; watch pass rates, corrections per week, seat usage, what people use | Real numbers and the fixes needed |
| 5. Windows and installers | Windows port; Mac and Windows installers; code signing | Out-of-the-box install on both |
| 6. Rollout | All 15 people, more role packs; move to AWS only if people need agents running while offline | Company-wide |

## Open questions

1. Does Anthropic confirm that a local install on each person's Team seat is fine?
2. Which team pilots, and what does that role do day to day?
3. Who is the Google Workspace admin?
4. Does IT manage the laptops (Jamf, Intune, Kandji)?
5. Which tools beyond Drive does each role need (CRM, Gmail or Outlook, Slack)?
