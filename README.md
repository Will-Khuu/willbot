<p align="center">
  <img src="public/icon-512.png" alt="will-bot: a team of Claude Code employees on your Mac." width="120" />
</p>

<p align="center">
  <a href="#quickstart"><strong>Quickstart</strong></a> &middot;
  <a href="docs/guide.md"><strong>Guide</strong></a> &middot;
  <a href="#faq"><strong>FAQ</strong></a> &middot;
  <a href="#roadmap"><strong>Roadmap</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-macOS-lightgrey" alt="macOS" />
  <img src="https://img.shields.io/badge/runs%20on-Claude%20Code-d97757" alt="Runs on Claude Code" />
  <img src="https://img.shields.io/badge/Next.js-16-black" alt="Next.js 16" />
  <img src="https://img.shields.io/badge/hosting-local%20only-2ea44f" alt="Local only" />
</p>

<br/>

# A team of Claude Code employees that works while you're away

Named employees, each a real Claude Code session, with a job, a memory and a folder.

**You hand out the work. They do it, and they ask before anything risky.**

will-bot is a chat app on your Mac for a small team of AI employees. A Chief of Staff hands tasks to the others. Routines run them on a schedule. When one needs your approval and you're not at the Mac, the card goes to your phone.

**Chat. Approve. Automate.**

![will-bot's sidebar of employees beside an empty chat with one of them](docs/images/will-bot.png)

| 1. Hire | 2. Hand out work | 3. Step away |
| --- | --- | --- |
| Dr Egg designs a new employee with a name, job and model, and you approve the hire. | Message an employee or the Chief. They work in real Claude Code sessions, in their own folders. | Routines keep running. Approvals and questions reach your phone, and employees text you when you ask. |

<br/>

## will-bot is right for you if

- ✅ You already use Claude Code and want several of them working at once, each on its own job.
- ✅ You want automations that run on a schedule, and cost nothing when there's nothing to do.
- ✅ You want to approve risky actions yourself, even from your phone.
- ✅ You'd rather everything stay on your own Mac, on your own Claude plan.

<br/>

## Features

A **Needs you** inbox gathers decisions and tracked work, with automatic follow-ups on outside replies and overdue work.

<table>
<tr>
<td align="center" width="33%">
<h3>🧑‍💼 Named employees</h3>
Each one is a long-lived Claude Code session with its own job, memory, folder and model.
</td>
<td align="center" width="33%">
<h3>🗂️ Chief of Staff</h3>
Hands tasks to the right teammate and gives you short summaries.
</td>
<td align="center" width="33%">
<h3>🥚 Hiring</h3>
Dr Egg designs new employees. Every hire waits for your approval.
</td>
</tr>
<tr>
<td align="center" width="33%">
<h3>⏰ Routines</h3>
Daily, weekday, weekly or every few hours, with a history of every run.
</td>
<td align="center" width="33%">
<h3>🚦 Prechecks</h3>
A quick command runs first. Nothing to do means no session and no usage.
</td>
<td align="center" width="33%">
<h3>📱 Phone approvals</h3>
Approve, deny and answer questions from Telegram, only when you're away from the Mac.
</td>
</tr>
<tr>
<td align="center" width="33%">
<h3>🧭 Model router</h3>
Picks Haiku, Sonnet or Opus for each message from your own role table.
</td>
<td align="center" width="33%">
<h3>📊 Usage meter</h3>
Shows your 5-hour and weekly plan limits, and pauses work when you hit one.
</td>
<td align="center" width="33%">
<h3>💼 Job-search pack</h3>
Job Scout, Application Tracker, Interview Coach and Follow-up Drafter in one request.
</td>
</tr>
</table>

<br/>

## Problems will-bot solves

| Without will-bot | With will-bot |
| --- | --- |
| ❌ You juggle several terminal sessions and lose track of who's doing what. | ✅ One roster shows each employee, what it's working on and what it needs from you. |
| ❌ An agent waits on an approval while you're out, and the task stalls. | ✅ The card reaches your phone after 3 minutes away, and one tap unblocks it. |
| ❌ Scheduled agents burn your plan checking for work that isn't there. | ✅ A precheck skips the run without starting a session. |
| ❌ Every new agent needs a prompt written from scratch. | ✅ Dr Egg writes the job, and starter packs hire a whole team at once. |
| ❌ You can't tell why an automation didn't run. | ✅ Each routine keeps its last 20 runs, with the reason for every skip. |

<br/>

## Why will-bot is different

| | |
| --- | --- |
| **Real Claude Code underneath.** | Employees get Claude Code's own prompt, your settings, plugins, skills, connectors and permission mode, exactly as `claude` would. |
| **You stay in charge.** | Take over any employee at any moment. Hires, risky tool calls and unattended commands all wait for your approval. |
| **Quiet by default.** | Your phone gets decisions while you're away, answers to phone texts, and texts you or a routine requested. |
| **Your plan, your Mac.** | It uses your Claude plan login, refuses to run on API keys by accident, and binds to 127.0.0.1. |

<br/>

## What will-bot is not

| | |
| --- | --- |
| **Not a hosted service.** | It runs on your Mac and serves only your Mac. Nothing listens on the network. |
| **Not a new agent framework.** | It's a UI and scheduler around Claude Code sessions. The agent is Claude Code itself. |
| **Not autonomous by default.** | Employees run in your permission mode and ask when Claude Code would ask you. |
| **Not multi-provider.** | It's built for Claude Code and a Claude plan. |

<br/>

## Quickstart

Free to run, local only, on your own Claude plan.

> **Requirements:** macOS, or Windows with Git for Windows; Node.js 24; and the Claude Code CLI logged in to your Claude plan.

```bash
git clone https://github.com/Will-Khuu/willbot.git
cd willbot
npm install
npm run dev
```

Open http://127.0.0.1:3000. The first start creates four employees: Chief of Staff, Research Bot, Builder Bot and Dr Egg.

> **Log in first.** Run `claude`, type `/login` and finish the browser sign-in. will-bot reuses that login. If `ANTHROPIC_API_KEY` is set in your shell, will-bot warns you and won't run employees.

### Keep it running

Run will-bot as a login item, so routines fire on time whenever you're logged in:

```bash
npm run background -- install     # build, start now, and start at every login
npm run background -- restart     # after pulling new code
npm run background -- logs        # recent server output
```

### Connect your phone

Open **Phone (Telegram)** at the bottom of the roster. Create a bot with @BotFather, paste its token, then send the pairing code to your bot. Text it to talk to the Chief; `/to <name>` switches employee. Employees answer phone texts with `message_phone`; chat output is never forwarded automatically. See the [guide](docs/guide.md#phone-telegram) for details.

<br/>

## FAQ

**Q: Does it use API credits?**<br/>
**A:** No. It uses your Claude plan login, and it refuses to start employees while an API key or other billing variable is set.

**Q: Can it run while I'm asleep?**<br/>
**A:** Routines run while will-bot is running and the Mac is awake. A run missed during sleep happens once when the Mac wakes.

**Q: What can an employee do without asking me?**<br/>
**A:** Whatever your Claude Code permission mode allows. Hires, and commands a routine will run on its own, always show an approval card.

**Q: Is my data sent anywhere?**<br/>
**A:** Chats, memory and settings stay as plain files in `./data`. Model calls go to Claude, as in any Claude Code session. With Telegram on, cards go through Telegram, and by default only their one-line summary.

**Q: How is it different from running several terminals?**<br/>
**A:** Employees keep memory, hand work to each other, run on schedules, and bring every approval to one place, including your phone.

<br/>

## Development

```bash
npm run dev           # dev server on 127.0.0.1:3000
npm test              # unit tests
npm run typecheck     # tsc --noEmit
npm run build         # production build
```

The full reference, covering settings, sessions, routines, safety and where data lives, is in the [guide](docs/guide.md).

<br/>

## Roadmap

- ✅ Named employees, Chief of Staff and hiring
- ✅ Routines with run history
- ✅ Keeps the Mac awake for routines while plugged in
- ✅ Routine prechecks
- ✅ Telegram approvals and questions, only when you're away
- ✅ Chat with the Chief and employees from Telegram
- ✅ Job-search starter pack
- ✅ Watch routines that run only when a command's output changes
- ✅ Needs-you inbox
- ⚪ Nightly memory tidy-up
- ⚪ Read-only look-around suggestions

<br/>

## License

No license yet. All rights reserved until one is added.

---

<p align="center"><sub>Built on Claude Code. Runs on your Mac.</sub></p>
