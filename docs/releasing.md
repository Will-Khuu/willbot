# Installing and releasing

How the one-line installers work, and how a new version reaches the people who use them.

## Installing

### Mac

The user opens Terminal and pastes one line:

```bash
curl -fsSL https://raw.githubusercontent.com/Will-Khuu/willbot/release/install.sh | bash
```

It then:

1. Asks for Apple's developer tools if they are missing. The user clicks Install.
2. Downloads the current release and its own copy of Node, and builds it.
3. Opens the browser to sign in to Claude, unless this Mac already is. Claude Code comes with will-bot.
4. Starts will-bot now and at every login, and opens http://127.0.0.1:3000.

Pasting the line again repairs an install or moves it to the current release. `ANTHROPIC_API_KEY` must not be set.

| What | Where |
|---|---|
| Versions, Node | `~/.will-bot` (about 1 GB per version, two kept) |
| Chats, memory, employees' files | `~/will-bot-data` |
| Logs | `~/Library/Logs/com.willbot.app.log` and `com.willbot.app.updater.log` |

### Windows

Needs Windows 10 version 1809 or later. The user opens PowerShell normally, not as administrator, and pastes one line:

```powershell
irm https://raw.githubusercontent.com/Will-Khuu/willbot/release/install.ps1 | iex
```

The steps are the same as on a Mac. It brings its own Git when the computer has none, so nothing needs administrator rights. A window may flash at login while will-bot starts.

| What | Where |
|---|---|
| Versions, Node, Git, logs | `%USERPROFILE%\.will-bot` |
| Chats, memory, employees' files | `%USERPROFILE%\will-bot-data` |

### Support

On a Mac, `~/.will-bot/will-bot` takes `status`, `logs`, `update` and `uninstall`. On Windows, `%USERPROFILE%\.will-bot\will-bot.cmd` takes the same words and `start`. Uninstall keeps the data.

## Releasing

Merging to `main` changes nothing for anyone. To send `main` to everyone:

1. Raise `version` in `package.json` (`npm version minor --no-git-tag-version`).
2. Add the version to `CHANGELOG.md`. People see these lines after the update.
3. Merge that, then run `npm run release`.

It releases what is on GitHub's `main`, whatever is in your folder. It runs the tests and the build in a temporary copy, so a will-bot running from your folder isn't disturbed, then moves the `release` branch. To undo a release, revert the change on `main` and release it as a new version.

## Auto-update

will-bot checks every hour while the computer is awake (`scripts/installed.sh` on a Mac, `scripts/windows.mjs` on Windows):

1. **Check** whether `release` moved.
2. **Build beside the running version**, in `releases/<commit>`. If that fails, nothing changes and it tries again next hour.
3. **Switch when idle.** It waits while an employee is working, needs an answer or runs its tests.
4. **Roll back** if the new version doesn't answer within a minute. That release is not tried again.
5. **Tell the user** with a note in the sidebar.

A rollback restores the code, not the data. A release that changes a data file's format must still be readable by the version before it.

Security: whoever can push to `release` runs code on every laptop. Protect the branch, and keep two-factor sign-in on.

## What never goes in this repo

The repo is public, and so are its branches, pull requests and history. Every employee in `marketplace/` is published in full, also one with `"listed": false`.

Keep these out: passwords and keys, server addresses, customer names and records, real exports, links to private documents, and internal plans. What an employee needs to know about one company goes in its own working folder during setup.

`npm test` looks for the most common of these in every tracked file, and so do the checks on a pull request. It can't recognize a customer's name or a confidential procedure, and a pushed branch is public before the checks run. So run it before you push.
