<p align="center">
  <img src="public/icon-512.png" alt="will-bot: a team of Claude Code employees on your computer." width="120" />
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> &middot;
  <a href="docs/guide.md"><strong>Guide</strong></a> &middot;
  <a href="#faq"><strong>FAQ</strong></a> &middot;
  <a href="#roadmap"><strong>Roadmap</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey" alt="macOS and Windows" />
  <img src="https://img.shields.io/badge/runs%20on-Claude%20Code-d97757" alt="Runs on Claude Code" />
  <img src="https://img.shields.io/badge/Next.js-16-black" alt="Next.js 16" />
  <img src="https://img.shields.io/badge/hosting-local%20only-2ea44f" alt="Local only" />
</p>

<br/>

# A team of Claude Code employees that works while you're away

Named employees, each a real Claude Code session, with a job, a memory and a folder.

**You hand out the work. They do it, and they ask before anything risky.**

will-bot is a chat app on your Mac or Windows computer for a small team of AI employees. A Chief of Staff hands tasks to the others. Routines run them on a schedule. When one needs your approval and you're not at your computer, the card goes to your phone.

**Chat. Approve. Automate.**

![will-bot's sidebar of employees beside an empty chat with one of them](docs/images/will-bot.png)

| 1. Hire | 2. Hand out work | 3. Step away |
| --- | --- | --- |
| Click **+** and pick a ready-made employee from the marketplace. | Message an employee or the Chief. They work in real Claude Code sessions, in their own folders. | Routines keep running. Approvals and questions reach your phone, and employees text you when you ask. |

<br/>

## will-bot is right for you if

- ✅ You already use Claude Code and want several of them working at once, each on its own job.
- ✅ You want automations that run on a schedule, and cost nothing when there's nothing to do.
- ✅ You want to approve risky actions yourself, even from your phone.
- ✅ You'd rather everything stay on your own computer, on your own Claude plan.

<br/>

## Features

A **Dashboard** shows what needs you, what you are waiting on and what is finished. A **Needs you** inbox gathers decisions and tracked work, with automatic follow-ups on outside replies and overdue work.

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
<h3>🥚 HR</h3>
Dr Egg checks on the team every week and tells you what needs fixing.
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
Approve, deny and answer questions from Telegram, only when you're away from your computer.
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
<h3>💼 Marketplace</h3>
Premade employees with their own playbooks, starting with a job-search team.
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
| ❌ Every new agent needs a prompt written from scratch. | ✅ Hire a ready-made employee from the marketplace, playbooks included. |
| ❌ You can't tell why an automation didn't run. | ✅ Each routine keeps its last 20 runs, with the reason for every skip. |

<br/>

## Why will-bot is different

| | |
| --- | --- |
| **Real Claude Code underneath.** | Employees get Claude Code's own prompt, your settings, plugins, skills, connectors and permission mode, exactly as `claude` would. |
| **You stay in charge.** | Take over any employee at any moment. Risky tool calls and unattended commands wait for your approval. |
| **Quiet by default.** | Your phone gets decisions while you're away, answers to phone texts, and texts you or a routine requested. |
| **Your plan, your computer.** | It uses your Claude plan login, refuses to run on API keys by accident, and binds to 127.0.0.1. |

<br/>

## What will-bot is not

| | |
| --- | --- |
| **Not a hosted service.** | It runs on your computer and serves only your computer. Nothing listens on the network. |
| **Not a new agent framework.** | It's a UI and scheduler around Claude Code sessions. The agent is Claude Code itself. |
| **Not autonomous by default.** | Employees run in your permission mode and ask when Claude Code would ask you. |
| **Not multi-provider.** | It's built for Claude Code and a Claude plan. |

<br/>

## Install

One line installs will-bot, starts it every time you log in and keeps it up to date.

**You need:**

- Windows 10 (version 1809 or later), Windows 11, or macOS 13 or later
- A paid Claude plan, on your own account
- About 3 GB of free space

### Windows

1. Open the Start menu, type **PowerShell** and open it normally, not as administrator.
2. Paste this line and press Enter:

   ```powershell
   irm https://raw.githubusercontent.com/Will-Khuu/willbot/release/install.ps1 | iex
   ```

3. Wait a few minutes. When your browser opens, sign in to Claude.

### Mac

1. Open **Terminal**.
2. Paste this line and press Enter:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/Will-Khuu/willbot/release/install.sh | bash
   ```

3. If your Mac asks to install developer tools, click **Install**. That can take 10 minutes or more.
4. When your browser opens, sign in to Claude.

### Start using it

will-bot opens at http://127.0.0.1:3000 when it's ready. Bookmark that page. You start with four employees: Chief of Staff, Research Bot, Builder Bot and Dr Egg. Pick one and send it a message.

Employees can run commands and change files on your computer. Read each approval card before you approve it.

### If something goes wrong

Paste the install line again. That repairs an install and keeps your chats. If that doesn't help, send these two files to whoever gave you will-bot. Look through them first, in case they hold anything private.

| | Files |
| --- | --- |
| Windows | `updates.log` and `will-bot.log` in `%USERPROFILE%\.will-bot\logs` |
| Mac | `com.willbot.app.log` and `com.willbot.app.updater.log` in `~/Library/Logs` |

### Uninstall

Your chats and employees' files stay in the `will-bot-data` folder in your home folder.

On Windows, in PowerShell. Ignore "The batch file cannot be found" at the end:

```powershell
& "$env:USERPROFILE\.will-bot\will-bot.cmd" uninstall
```

On a Mac, in Terminal:

```bash
~/.will-bot/will-bot uninstall
```

### Connect your phone

Open **Phone (Telegram)** at the bottom of the roster. Create a bot with @BotFather, paste its token, then send the pairing code to your bot. Text it to talk to the Chief; `/to <name>` switches employee. Employees answer phone texts with `message_phone`; chat output is never forwarded automatically. See the [guide](docs/guide.md#phone-telegram) for details.

<br/>

## FAQ

**Q: Does it use API credits?**<br/>
**A:** No. It uses your Claude plan login, and it refuses to start employees while an API key or other billing variable is set.

**Q: Can it run while I'm asleep?**<br/>
**A:** Routines run while will-bot is running and your computer is awake. A run missed during sleep happens once when it wakes.

**Q: What can an employee do without asking me?**<br/>
**A:** Whatever your Claude Code permission mode allows. Commands a routine will run on its own always show an approval card.

**Q: Is my data sent anywhere?**<br/>
**A:** Chats, memory and settings stay as plain files on your computer, in `will-bot-data` in your home folder. Model calls go to Claude, as in any Claude Code session. With Telegram on, cards go through Telegram, and by default only their one-line summary.

**Q: How is it different from running several terminals?**<br/>
**A:** Employees keep memory, hand work to each other, run on schedules, and bring every approval to one place, including your phone.

<br/>

## Development

To run will-bot from the code instead of installing it, you need Node.js 24, git, and the Claude Code CLI logged in to your Claude plan (run `claude`, then `/login`). On Windows, use Git for Windows.

```bash
git clone https://github.com/Will-Khuu/willbot.git
cd willbot
npm install
npm run dev           # dev server on 127.0.0.1:3000
npm test              # unit tests
npm run typecheck     # tsc --noEmit
npm run build         # production build
```

On a Mac, you can also run your copy of the code as a login item:

```bash
npm run background -- install     # build, start now, and start at every login
npm run background -- restart     # after pulling new code
npm run background -- logs        # recent server output
```

The full reference, covering settings, sessions, routines, safety and where data lives, is in the [guide](docs/guide.md).

<br/>

## Roadmap

- ✅ Named employees, Chief of Staff and hiring
- ✅ Routines with run history
- ✅ Keeps the computer awake for routines while plugged in
- ✅ Routine prechecks
- ✅ Telegram approvals and questions, only when you're away
- ✅ Chat with the Chief and employees from Telegram
- ✅ Employee marketplace, starting with a job-search team
- ✅ Watch routines that run only when a command's output changes
- ✅ Needs-you inbox
- ⚪ Nightly memory tidy-up
- ⚪ Read-only look-around suggestions

<br/>

## License

No license yet. All rights reserved until one is added.

---

<p align="center"><sub>Built on Claude Code. Runs on your Mac or Windows computer.</sub></p>
