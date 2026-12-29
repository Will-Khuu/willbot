# One workspace per client

A will-bot data folder can be made the workspace of one client. Use one per client, each with its own will-bot. One will-bot never serves two clients: there is no client menu, and no model decides whose task something is.

A will-bot without a workspace works as it always has.

## Set up a client

The safest setup is a separate computer, or at least a separate user account on the computer, for each client. An employee in a normal chat can run commands and read any file its user account can read, so two data folders under one account are kept apart by will-bot's own checks, not by the operating system.

1. Sign in to the client's user account. Install will-bot, but don't start it on any existing data.
2. Make the workspace in a new, empty folder. Name the environments its exports come from, as their guide files write them:

   ```
   WILLBOT_DATA=/full/path/north-mill node scripts/client-workspace.mjs "North Mill" north-live
   ```

   Keep the folder out of any folder that has its own `CLAUDE.md` or `.claude`, because Claude Code can read those from the folders above.
3. Sign Claude Code in for this workspace, with an account that has only this client's connectors: `CLAUDE_CONFIG_DIR=/full/path/north-mill/claude claude`, then `/login`. Install the plugins the employees need there too. Nothing is taken over from `~/.claude`.
4. Start will-bot on it. Two on one account also need their own port and service name:

   ```
   WILLBOT_DATA=/full/path/north-mill WILLBOT_PORT=3101 WILLBOT_LABEL=com.willbot.north-mill npm run background -- install
   ```

   Give the same `WILLBOT_LABEL` and `WILLBOT_PORT` to every later `npm run background` command.
5. In the details panel, check that the account is the client's and that the connected tools are only what you expect. claude.ai connectors start turned off. To use them, remove `disableClaudeAiConnectors` from `claude/settings.json` in the workspace, after checking the account.
6. If you use Telegram, make a new bot for this client.
7. Hire the employees here. Give them only folders that hold this client's files. Never copy a data folder, or files out of one, to start another client.

## What will-bot checks

- **Every record.** Each file will-bot stores for chats, memory, the handbook, tests, reminders, routines and the team starts with a line that names its workspace. One with another name, or none, is not used.
- **Every task.** A task is stamped before its notes are collected. The stamp, its helpers' tasks, its sources, its employees' folders and their memory are checked at the start and before each step. At the start a problem refuses the task. Later it pauses the task and says why in the employee's chat, without calling a model. Cancel it, or fix what it names and send any answer: it then goes on from the step where it stopped.
- **Tasks from elsewhere.** A task record with another stamp shows only as "A task from another client workspace". Its words, files and history are not shown.
- **Folders.** A working folder, extra folder or source inside another client's data folder is refused, also through a link.
- **Exports.** A `_guide.md` that names an environment not in `client-workspace.json` is refused. The same name at two clients can't be told apart.
- **A sorter that fails.** Notes are checked before a model sorts them. If the sort fails, the task gets all of them, as in any will-bot: they are all this client's, and leaving them out could lose a fact the task needs.

## What it can't check

- Files outside any workspace, such as a shared folder or a download, say nothing about whose they are. Nor does text someone pastes into a chat.
- Files employees keep in their working folders, such as `corrections.md`, carry no stamp.
- Which accounts, connectors, browser sign-ins and shell variables the computer offers. will-bot does not compare them between clients.
- A parent folder of another client's workspace, such as the home folder, is not refused as a working or extra folder.
- An ordinary will-bot's data folder has no name on it, so its files are not recognised as someone else's.

## Before real records of two clients are on one computer

All of this must be true:

1. Each client has a separate workspace made by the script, and nothing was copied into it.
2. Each has its own user account, or you accept that a chat employee could open the other's files.
3. Each is signed in to its own Claude account, with only its own connectors, and you looked at both lists.
4. No working or extra folder is shared, or sits above another client's folder.
5. The tests pass on the version you installed, and you tried a made-up marker in each workspace with the real accounts and could not find it from the other.
