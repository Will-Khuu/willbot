<p align="center">
  <img src="public/icon-512.png" alt="will-bot icon" width="120" />
</p>

# will-bot

A chat app on your Mac or Windows computer for a small team of AI employees. Each one is a real Claude Code session with a name, a job, a memory and a folder. You hand out the work, and they ask before anything risky.

![will-bot's sidebar of employees beside an empty chat with one of them](docs/images/will-bot.png)

This page covers installing and the basics. The [guide](docs/guide.md) is the full reference, and the [changelog](CHANGELOG.md) lists what's new.

## Install

One line installs will-bot, starts it every time you log in and keeps it up to date.

**You need:**

- Windows 10 (version 1809 or later), Windows 11, or macOS 13 or later
- A paid Claude plan, on your own account
- About 3 GB of free space
- For AMS Reporting and AMS Work Requests only: [Python](https://www.python.org/downloads/) 3.8 or later. will-bot doesn't install it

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

will-bot opens at http://127.0.0.1:3000 when it's ready. Bookmark that page. You start with four employees: Chief of Staff, Research Bot, Builder Bot and Dr Egg, who works in the background under **Hidden**. Pick one and send it a message.

Employees can run commands and change files on your computer. Read each approval card before you approve it.

### If something goes wrong

If an employee says it can't authenticate, sign in to Claude again. will-bot comes with its own Claude Code, so there is nothing else to install.

On Windows, in PowerShell:

```powershell
& "$env:USERPROFILE\.will-bot\will-bot.cmd" sign-in
```

On a Mac, in Terminal:

```bash
~/.will-bot/will-bot sign-in
```

For anything else:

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

Open **Phone (Telegram)** at the bottom of the roster. Create a bot with @BotFather, paste its token, then send the pairing code to your bot. Texts go to the Chief, and `/to <name>` switches employee. See [Phone (Telegram)](docs/guide.md#phone-telegram) for details.

## Features

**The team**

- **Chief of Staff** hands each request to the employee whose job it is.
- **Marketplace.** Click **+** to hire a ready-made employee, playbooks included: AMS Marketing, AMS Reporting, AMS Work Requests, a job-search team, and a Reviewer.
- **Dr Egg** is HR. He checks on the team every week and tells you what needs fixing.
- **Tracked tasks.** An employee writes, the Reviewer checks it against the sources, and you get the finished file.
- **Model router.** Picks Haiku, Sonnet or Opus for each message, from the employee's playbooks and your own role table.
- **Tests and corrections.** Check that an employee picks the right playbook, and turn your corrections into new tests.

**Automation**

- **Routines** run daily, on weekdays, weekly or every few hours. Each keeps its last 20 runs, with the reason for every skip.
- **Prechecks** run a command first. If there's nothing to do, no session starts and no usage is spent.
- **Watch mode** runs a routine only when a command's output changes.

**Staying in charge**

- **Dashboard** shows what needs you, what you're waiting on and what's ready to use.
- **Phone approvals.** After 3 minutes away from your computer, approvals and questions go to Telegram.
- **Take over** pauses any employee until you hand control back.
- **Usage meter** shows your 5-hour and weekly plan limits, and pauses work when you hit one.

## FAQ

**Does it use API credits?** No. It uses your Claude plan login, and it refuses to start employees while an API key or other billing variable is set.

**Can it run while I'm asleep?** Yes, while your computer is awake. will-bot keeps it awake for routines while it's plugged in with the lid open. A run missed during sleep happens once when it wakes.

**What can an employee do without asking me?** Whatever your Claude Code permission mode allows. Commands an employee wants a routine to run on its own always show an approval card.

**Where does my data go?** Chats, memory and settings stay on your computer, in `will-bot-data` in your home folder, and the server listens only on 127.0.0.1. Model calls go to Claude, as in any Claude Code session. With Telegram on, approval cards send only their one-line summary by default. Questions and texts go in full.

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

Merging to `main` changes nothing for anyone who installed will-bot. See [Releasing](docs/company-rollout.md#releasing) to send out a new version.

## License

No license yet. All rights reserved until one is added.
