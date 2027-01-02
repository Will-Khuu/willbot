# will-bot guide

The full reference. For the overview and quickstart, see the [README](../README.md).

A chat UI for a small team of Claude Code employees on your Mac or Windows computer. Each employee is a persistent, named Claude Code session with a job, a memory and a working folder. A Chief of Staff hands work to the others.

Employees run as real Claude Code sessions. They get Claude Code's own system prompt, your settings, plugins, skills, claude.ai connectors, CLAUDE.md files and permission mode, as `claude` would in that folder. will-bot adds the employee's name, job and memory to the end of the prompt, and a chat UI on top.

## Setup

will-bot uses your Claude plan login, not an API key.

1. Log in once with the Claude CLI. Run `claude`, then type `/login` and finish the browser sign-in. The Agent SDK reuses this login.
2. Make sure `ANTHROPIC_API_KEY` is not set in the shell that starts the app. If it is set, the app shows a warning and refuses to run employees.
3. Install and start:

   ```sh
   npm install
   npm run dev
   ```

4. Open http://127.0.0.1:3000.

Other scripts:

- `npm run typecheck` runs `tsc --noEmit`.
- `npm run build` builds for production. `npm start` serves the build on 127.0.0.1.
- `npm test` checks the take-over rules, the session state machine, question answer validation, the model router, the task list, activity detail truncation, plan usage parsing, routine scheduling and ownership, attachment names and path checks, the file search filter and score, and extra folder validation.

## Run it in the background

will-bot can run as a macOS login item, so it is always at http://127.0.0.1:3000 while you are logged in and routines fire on time:

```bash
npm run background -- install     # build, start now, and start at every login
npm run background -- restart     # after pulling or changing code: rebuild and restart
npm run background -- status
npm run background -- logs        # last 50 lines of ~/Library/Logs/will-bot.log
npm run background -- uninstall   # stop it and remove the login item
```

It runs `next start` as a LaunchAgent (`~/Library/LaunchAgents/com.willbot.app.plist`) that restarts it if it crashes. For development, run `npm run dev -- -p 3001` next to it; the background server keeps running routines.

A will-bot from the one-line installer updates itself instead. See [Installing](company-rollout.md#installing). It is also the way to run will-bot in the background on Windows.

## Starter employees

The first start creates four employees.

- **Chief of Staff** coordinates the others and gives you short summaries. When a request is part of someone's job, it hands it over right away in your words, without looking into it first, and tells you who has it. It only hands out and manages work: how the work is done, and what kind of file comes out, is up to the employee and its playbook. The Chief can't pick a playbook, doesn't change or convert what an employee made, and asks you only the questions the employee has. When something is nobody's job it says so, and does it only if you ask. When that employee is paused, it says so. Its team is every other employee that is not paused. It delegates with Claude Code's Agent tool, using an employee's id as the subagent type. A teammate runs inside the Chief's session with its own job, memory, model and browser setting.
- **Research Bot** answers quick questions from the web with sources. For bigger ones it shows a plan first, then sends out up to three researchers at the same time, has a separate checker go through the citations, and saves a brief in its folder. Its playbooks come with will-bot, like a marketplace employee's, and it works in its own chat. If you gave it playbooks of your own before 0.18.0, it keeps those.
- **Builder Bot** makes small code changes in its folder. Its browser and model router are on.
- **Dr Egg** is HR. He checks how the other employees are doing, tells you what is wrong and suggests a fix. He works in the background, under **Hidden** at the end of the sidebar. See [Dr Egg](#dr-egg).

### Dr Egg

Ask Dr Egg "how's the team doing?" at any time. Every Monday at 9:00 AM his **Weekly checkup** routine also checks everyone by itself. The checks are plain code, so a healthy week makes no model call and only shows "All well" in the routine's history. If something new is wrong, or something is still broken, he writes a short report in his chat. **Run now** works the same way.

| He reports | When |
| --- | --- |
| A failing routine | Its last 2 runs ended in an error, or its precheck couldn't run |
| A routine that keeps being skipped | Its last 3 scheduled runs were blocked, or 2 for a weekly routine. "Nothing to do" doesn't count |
| A watch that turned itself off | After 5 runs with no reply from you |
| Errors | 2 or more in a chat within 7 days, outside routines |
| Unanswered cards | 2 or more expired within 7 days, or a Needs you item is over 7 days old |
| Falling test scores | 2 or more fewer tests passed than in the run before, or the same test failed twice. Routing tests and task tests are counted separately |
| Repeated corrections | 3 in 30 days, or 2 for the same playbook |
| A playbook that keeps causing the same problem | As soon as it repeats, and again when a fix tested better |
| An account that needs sign-in | For marketplace employees that list it as required |
| A missing plugin or working folder | As soon as it is gone |
| An unused employee | After 21 days with no messages and no routine on. He reports it once; the Chief is exempt |

He only watches. will-bot refuses him commands, file changes, subagents, messages to other employees, prechecks and any browser. He can read files, search the web, use your connected claude.ai accounts, and manage his own memory, routines and tracked items. Because of this the Chief messages him instead of running him inside its own session.

A weekly checkup alone doesn't keep your computer awake. If it was asleep on Monday morning, the checkup runs when it wakes.

If you had will-bot before this change, Dr Egg moves to HR on the next start and says so in his chat. A job text you edited stays as it is.

### Marketplace

Click **+** at the top of the sidebar to hire a premade employee. This is the only way to add one. Employees you made yourself in an older version stay on your team. Its page shows its job, the accounts it needs and its routines. After you click **Hire**, its chat opens with a message that says what it needs from you. Its routines stay off until you turn them on. You can hire each one once.

The first four are for a job search: **Job Scout**, **Application Tracker**, **Interview Coach** and **Follow-up Drafter**. The Follow-up Drafter writes drafts and never sends them. **AMS Marketing** drafts emails, posts, case studies and event kits for one company, AMS, and never publishes them. On your first request it asks which Google Drive folder to use, and saves every finished draft there as a Google Doc. Connect Google Drive in Claude first. **AMS Reporting** builds reports for one company, AMS, from JD Edwards data. It opens a terminal window for each export, and you type your JD Edwards password there, not in the chat. **AMS Work Requests** creates work requests in JD Edwards for AMS. It shows you every row first, and nothing is sent until you approve the rows and type your password in its terminal window. **Ask AMS** answers questions from one Google Drive folder and links the files it used. Connect Google Drive in Claude, then paste the folder's link under **Drive folder** in its details panel. will-bot refuses it everything else: other Drive files, other accounts, the web, commands, attachments and files on your computer. Everyone sets their own folder, so give your team the same link.

A marketplace employee's playbooks come with will-bot and improve when will-bot updates. Its chat, memory, files, job, settings and routines stay as you have them. You can't edit its playbooks. Correct it in chat instead, and it remembers what you prefer.

Employees are folders in `marketplace/`. To add one, copy an existing folder, change its files and run `npm test`, which checks that it is complete and contains no email address or home folder path. The repo is public, so also read it yourself for anything private. Before a release, run `npm run check-plugins` on a Mac and on Windows. To retire one, set `"listed": false` in its `employee.json`; never delete its folder, because people who hired it still use it.

Two optional lists in `employee.json` say more about the job. `responsibilities` is the work it can be given. `constraints` is what always holds, such as "Never publish anything"; the employee is told these in every chat and task, and they show under its job. **Reports to**, in an employee's settings, is the Chief of Staff unless you pick someone else.

### Messaging each other

Any employee can message another one directly with its `message_teammate` tool, and `list_teammates` lists who it can reach. The message shows in the recipient's chat under the sender's name, and the recipient works on it in its own session. The reply comes back the same way, as a new message in the sender's chat, so the sender does not wait for it. The recipient is told the message came from a teammate, and that your instructions and its own playbooks win. A chain of teammate messages stops after 6 in a row; your next message or routine starts a new chain. An employee cannot message one that is paused, retired, deleted or working for the Chief. The Chief still delegates with the Agent tool as before.

AMS Reporting gets other employees' requests only as messages, never as tracked tasks. A tracked task has no commands, so it can't calculate a report from an export or open the JDE login window. The one exception is the [work order backlog](#reports-that-will-bot-calculates), which will-bot calculates itself.

## Dictation and Talk

Both use your browser's speech recognition, so open will-bot in Chrome, Edge or Safari and allow the microphone. The browser may send your audio to its maker to turn it into text.

- **Dictate** (the microphone) types what you say into the message box, after anything already there. It stops when you are quiet for five seconds, or when you click it again, type or send.
- **Talk** (the sound wave, shown while the box is empty) is a spoken conversation. Speak, and will-bot sends your message when you pause for five seconds. It reads the reply aloud and then listens again. **Talk now** cuts off the reply. The x ends the conversation, and so does a minute of silence.

Approvals and questions are announced, but you answer them on the screen. Code and tables are not read aloud. Talk uses your computer's voices. On a Mac, you can download better ones in System Settings under Accessibility.

## New and past chats

**New chat** (the pencil in the chat header) starts an empty chat. The employee keeps its job, memory, files and routines, but no longer has the old chat in front of it. **Past chats** (the clock with an arrow) lists the others, most recently used first. Click one to open it and carry on where it left off. Both wait until the employee has finished its work.

Every chat is kept, and nothing is summarized. An employee can search all of its chats, so you can mention something from an old one. Messages from routines, teammates and your phone go to the chat that is open.

A chat that grows very long starts fresh on its own, in the same chat. Past 250,000 tokens (or 150,000 on a model that holds only 200,000), the employee finishes its reply and then writes a handoff: what you asked for, what is done and decided, what is left, and where the files are. Your next message starts a new conversation that reads it first. The chat shows a line when this happens; open it to read the handoff. The file is in `.will-bot/handoffs/` in the employee's working folder, and you can correct it before you send your next message. If the handoff can't be written, the employee starts fresh without it and searches the old chat when it needs to.

## Ordering employees

Drag an employee up or down the roster to move it, or select it and press Option+Up or Option+Down (Alt on Windows). Pinned employees stay above the others, so each group keeps its own order. Clear the search box first, because the full list must show.

## Pinning employees

Point at an employee in the roster and click the pin to keep it at the top. Click again to unpin. Pinned employees keep their order among themselves, and pins stay after a restart or update. The narrow roster has no pin button, but pinned employees still come first.

To pass on unfinished work, employees use a built-in handoff skill. It sends the request, what is done, what is left and where the files are, because the recipient can't see the sender's chat. The skill is adapted from [Matt Pocock's](https://github.com/mattpocock/skills) (MIT).

The Chief also messages marketplace employees, instead of running them inside its own session, so their answers arrive a little later.

## Per-employee settings

Set these in the right panel. The screen button in the chat header shows or hides it, and the details button opens it at the job.

- **Working folder.** The session's working directory. Type an absolute path, or use **Choose folder…**. The default is `data/workspaces/<id>`. Claude Code keeps conversations per folder, so changing it closes the session and starts a new conversation in the new folder.
- **Also has access to.** Extra folders, described under Folders and context.
- **Model.** Default uses your Claude Code model. Haiku, Sonnet and Opus pick that model. A change applies to the live session at once. With the router on, the field shows Router and is locked.
- **Pick the model per task (pstack table).** Turns on the model router, described below. On by default; turn it off to keep one fixed model.
- **Browser.** Adds the Playwright MCP server (`@playwright/mcp@0.0.84`, headless, isolated profile), writing its output to `<folder>/.playwright`. Off by default, on for Builder Bot.
- **Job and memory.** Both are part of the prompt. An edit reopens the session: at once if it is idle, else when its turn and background work end.

No turn limit is set, as in a Claude Code session.

## Folders and context

Give an employee folders and files the way you do in a Claude Code desktop session.

- **Folder picker.** **Choose folder…** and **Add folder…** open the macOS folder dialog, starting in the working folder. Cancel leaves everything as it was.
- **Extra folders.** "Also has access to" lists folders the session can use beside its working folder, as Claude Code's `--add-dir` does. Each must be an absolute path to a folder that exists, up to 20. A change reopens the session like a job edit, and the conversation continues: extra folders do not change the session's project. The Chief also gets every teammate's folders, since teammates run inside its session. A folder deleted later is skipped.
- **Attachments.** Attach files with the + button in the composer, by dropping them on the chat, or by pasting an image. Each shows as a file card above the composer while it uploads; × removes it. Up to 10 files per message, 20 MB each. A file is saved to `<working folder>/.will-bot/attachments/<yyyymmdd-hhmmss>-<name>`, with the name reduced to letters, digits, dots, dashes and underscores. The message tells Claude Code `Attached file: <path>` for each, so it can read any of them. PNG, JPEG, GIF and WebP images also go in as images, which Claude Code scales down as it does for a pasted screenshot.
- **Sent attachments.** Your message shows each file as a card with its type, name and size, and images with a thumbnail. Thumbnails come only from the employee's current attachments folder, so after a working folder change older ones no longer show.
- **@-mentions.** Type `@` in the composer to list files from the working folder and extra folders that match what follows it. Arrow keys move, Enter or Tab picks, Escape closes. A pick inserts `@<absolute path>`, quoted if it has spaces, and Claude Code reads that file into the message as it does in a terminal session. The search looks at up to 5,000 entries, nearest first, and skips `node_modules`, `.git`, `.next`, `dist`, `build` and dot-folders, except `.will-bot/attachments`. It shows the best 20 matches: a name that starts with the text, then a name that contains it, then a path that contains it, then the letters in order.

## Live sessions

Each employee has one long-lived Claude Code session, not one process per message.

- The first message opens it, resuming the saved conversation. Before that message goes in, will-bot waits up to 12 seconds for your claude.ai connectors to connect.
- Later messages join the same session, even while it is working, the way Claude Code takes messages mid-turn. The exceptions are a paused employee and one working for the Chief.
- `POST /api/chat` returns at once. Replies stream on `GET /api/chats/<id>/stream`. Every item is saved to the chat file before it is sent, so a reload shows everything.
- **Stop** interrupts the current turn and keeps the session. **Take over** interrupts, closes the session and pauses the employee. **Hand back** unpauses it. **Retire** closes the session for good.
- A session closes after 15 minutes idle with no background tasks. The next message reopens it.
- Background agents and shell commands run as they do in Claude Code. Their start and finish show up in the chat.
- Status is **working** while a turn or a background task runs, **needs your answer** while an approval or question waits, **paused** after Take over, and **idle** otherwise.

## Hiding an employee

Turn on **Hide from the sidebar** in an employee's details panel to keep it out of the list while it goes on working. Its routines still run, and others can still give it work. You find it under **Hidden** at the end of the list, or by searching. It comes back into the list by itself when it has a new message or needs you, and leaves again once you have read or answered it. Dr Egg starts hidden. The Chief of Staff can't be hidden.

## Retiring an employee

**Retire**, at the end of the details panel, takes an employee off the team and keeps everything it did: chats, memory, tests, tasks, files and what its routines did. First you see what it still has open.

- **What stops.** Its own running tasks are cancelled and stay in the records. Its routines are turned off. It can't be messaged, given work or handed back.
- **What goes on.** Tasks it asked others for. Their questions wait for you on the Dashboard, and a result goes into the chat of the employee who did the work. A draft it wrote that waits for your decision can still be approved or cancelled. If the Reviewer is retired during a task, you are asked to check the draft.
- **Restore.** Open the employee under **Retired** at the end of the list and press **Restore**. Its routines stay off until you turn them on.
- **Delete permanently.** Only for a retired employee. You see what will be deleted and what is kept, and if anything changes in the meantime, nothing is deleted and you see the new list first. This removes its chats, memory, routines, tracked items, tests and the tasks it worked on. Tasks it only asked for or reviewed are kept and say "a deleted employee". Its working folder and the files it delivered are never deleted.

The Chief of Staff can't be retired.

## Team handbook

The team handbook holds **How we work**, your methodology in free text, and **About you**, dated facts about you. Every employee reads it in its prompt, including teammates a lead delegates to. When an employee calls its `remember` tool with `about_user` set, the fact goes into the handbook instead of that employee's own memory. The Handbook and Plugins pages are hidden from the sidebar for now; employees still follow the saved handbook and use their plugins. Changes apply when each employee's session next opens.

## Tracked tasks

Ask your Chief of Staff for a finished piece of writing and it gives the right employee a tracked task. Hire the **Reviewer** from the marketplace first.

1. The employee writes one file from the sources you approved. It has no web, accounts or commands while it does.
2. will-bot checks the file: that it exists, that no section is missing or empty, and any limits the playbook sets.
3. The Reviewer checks it against its sources and the employee's `verify.md`. will-bot looks for percentages, amounts of money and multiples such as "3x" in the file, and sends a review back once when the Reviewer missed one. If it is still missing, you are asked. Fixes go back to the writer, up to 3 drafts. A newly hired Reviewer uses Sonnet, which caught every planted mistake in our tests of posts for about 60% less than Opus. You can pick another model in its details.
4. The finished file goes to the employee's `drafts/` folder and the Chief tells you. If it can't pass, or something is missing, it appears in **Needs you**.

**Tasks** in the details panel shows every step, score, cost and token count. There you can answer, send a draft back, accept it as it is, or cancel. Your decision counts only for the version on your screen: if the task changed in the meantime, nothing is decided and you see the new version first. A task picks up where it was after will-bot restarts.

**Tasks inside a task.** A document made by someone else is one line, with its own steps under **Its steps**, as deep as it goes. Times count from when the whole task was given, so "0:00 to 2:36 · side by side with "post"" shows what ran at once.

**Workflow check.** When a task ends, will-bot compares its records with its workflow, without a model: the right employees did it, each step was due when it came, and it ended where it should. Success needs a file and a passed last check, or your OK. The result is at the bottom of the task, and a warning lists anything that is off. It judges how the work went, not how good the writing is.

**Who gets it.** When nobody was named, the Chief can leave the choice to will-bot. One small Sonnet call compares the task with everyone's job, responsibilities and playbooks. The task starts only when it fits exactly one employee. When it fits several, the Chief asks you to pick. When it fits nobody, the Chief says so.

**Asking a teammate.** An employee in the middle of a task can ask another one for a separate document it needs, at most twice per task. It can ask employees that have playbooks or listed responsibilities. That is a tracked task of its own, with its own review, and a file that passes becomes a source for the first task. If you accept one that did not pass, the first employee and the Reviewer get it as background, with what failed. Nothing that is only in there counts as proven, unless you confirm it in your answer. That also holds for tasks saved before will-bot kept this: it works out from their records what had passed, and a file whose records are gone counts as not proven. If it fails, the first employee is told what went wrong and never gets a made-up result. Its cost counts toward the first task's budget. Cancelling a task cancels what it asked for. If the teammate has a question, it reaches you through whoever you gave the task to.

**No circles.** Work can't go back to someone who is already waiting on it, and can be passed on at most 3 times. An employee that keeps assigning tasks without hearing from you is stopped after 6 results or messages in a row. All of this still holds after a restart.

Each step is told only what its task needs. When a task starts, one small Haiku call reads the employee's memory and your notes in the handbook, and leaves out the ones that are plainly about something else. If that call fails, everything goes in. A step that follows a playbook can open only the skills that the playbook, the checklist, the handbook or the employee's job names. A step without a playbook can open them all. What was remembered at the start stays fixed until the task ends, so a memory saved half way counts from the next task.

**What it was given**, under each step, lists the job, handbook version, notes, playbook, sources, feedback, instruction files and skills. The short code after each one changes when its text changes. Notes that were left out are listed below that.

To have limits checked, add them to the top of a playbook. Each name is a heading the file must have, with something under it:

```
---
sections: Account, Headline, Post, Image
words: Post 60-150
characters: Headline 1-49
links: Post 0-1
hashtags: Post 0-3
---
```

To have the Reviewer use another checklist than `verify.md` for one playbook, put the file beside `verify.md` and name it at the top of the playbook: `checklist: verify-launch.md`.

### Reports that will-bot calculates

A playbook with `report: work-order-backlog` at the top makes a report whose numbers come from will-bot's own code. AMS Reporting has one, for the maintenance work order backlog. A real pull needs its rules confirmed first: what its columns and codes mean, and which records belong in the report.

You do that once for each pull, environment and site. AMS Reporting drafts the rules from your documentation, for example in Google Drive, and will-bot tries them on a real export. Then a card shows you every status with its meaning and number of orders, one order to compare with JDE, where each rule comes from, and anything the documentation didn't say. Only your **Approve** saves them, in `data/backlog-rules.json`. The card isn't sent to your phone, where you couldn't read all of it. When rules change, tasks that started with the old ones can't be used any more, so start a new report.

1. **The export is checked first.** It needs one CSV and its `_guide.md` from the same pull, and the guide must show no sign of missing records, such as JDE saying that more exist or exactly 100 rows. You aren't asked for a count, so the report says that its count wasn't compared with JDE. The pull, environment, pull time, columns and rows must agree too. If anything is off, the task waits for you with the reason and shows no totals. Sending it back checks the same files again. For a better export, start a new task.
2. **will-bot writes the report.** The employee may only put the follow-ups in order and add a short note to each. The export itself never goes into a prompt.
3. **You get an interactive page.** When you asked for the report in AMS Reporting's chat, it opens in your browser by itself. You can also open it from the chat or the task. Filter by clicking a total, a crew or an age, search, and sort any column. **Export to Excel** saves the orders you see, with the follow-ups, totals and source on their own sheets. The page is one HTML file that needs no internet, so you can also share the file in `drafts/`. A text version is saved beside it.
4. **will-bot compares every draft with the export**, and once more before delivery. A changed number, a swapped order or a made-up one fails, whatever the Reviewer says. You can't accept a report that doesn't match.

AMS Reporting may give this task to itself, so you can ask for the report in its own chat. The Reviewer still has to be hired.

### Workflows

Every tracked task follows a workflow: which steps there are, and what comes next. The standard one is write, check, review, and revise until it passes or you are needed. A playbook can name its own, for example to have two documents made at the same time and ask you before they go into one file.

Put the workflow in a `workflows` folder beside `playbooks`, and name it at the top of the playbook: `workflow: launch-kit.json`. `scripts/fixtures/workflow/launch-kit.json` is a working example. `start` says where it begins, and `nodes` holds the steps:

| Type | What happens | How it can end |
|---|---|---|
| `draft` | The employee writes the file. | `drafted`, `missing`, `unchanged` |
| `task` | A separate document is made and reviewed as a tracked task of its own. `employee` is a marketplace or employee id. Leave it out to keep the task with the same employee; then `playbook` must be set, or `null` for none. `uses` lists earlier tasks whose files it needs. | `succeeded`, `failed` |
| `combine` | will-bot joins the files of the tasks in `parts` into one. A missing part is marked `[CONFIRM: …]`, and the result names every missing part and any part you accepted though it had not passed. | `drafted` |
| `check` | will-bot checks the file against the playbook's limits. | `passed`, `failed`, `stuck`, `drafts_used_up` |
| `review` | The Reviewer judges the file. A failed review stays on record until the same review passes the file or a corrected draft passes. A `check` never clears it. When the budget runs out before a review the file still had to get, you can accept the file, and the result says that review never ran. The same goes for a draft step it still had to go through, also when you had said it could go on. | `passed`, `failed`, `invalid`, `stuck`, `drafts_used_up` |
| `human` | You are asked, with the text in `ask`. | `accept`, `revise` |
| `join` | Waits until every branch is here. | `all_succeeded`, `any_failed` |
| `end` | The task is over. `status` is `succeeded` or `failed`. | |

`next` is the name of the next step, or a list of arrows. The first arrow whose `when` is true is taken; one without `when` always is. `"to": ["post", "email"]` starts both at once. Only tasks can run side by side, and will-bot works on two at a time.

- **Limits.** `atMost` says how often an arrow may be taken until you step in, or `"drafts"` for the task's own number of drafts. `"drafts"` can't limit a draft that breaks, because it makes no draft.
- **Failures.** `tries` says how often a step is tried before it counts as failed: 3 for technical errors, 1 for a `task` unless you say otherwise. An arrow with `"when": "error"` says where to go then, and its `atMost` counts like any other. Without one, or when its limit is used up, the task ends as failed.
- **Budget.** Tasks that start together share what is left of the budget.

A workflow with a mistake is refused before anything starts, and the message says what to change. That covers a step that doesn't exist, a step with no way to an end, a loop without a limit, branches that don't meet, and success without a check, a review or your OK. A task that a workflow starts follows the standard workflow itself. A task keeps the workflow it started with, also after a restart or an edit.

## Tests

Tests check an employee's playbooks skill, which is in `.claude/skills/playbooks/` in its working folder, or in its plugin for a marketplace employee. Each test is a request, the playbook the employee should open for it (or none, when it should answer directly) and a few words on what a good answer does. Add them under **Tests** in the details panel.

**Run tests** sends each request to the employee one at a time, as a plan-only training test. The employee gets its real prompt and settings but only the Read, Glob, Grep and Skill tools, so nothing is sent, written or contacted. It replies with the playbook it would use, its steps and its check. A test passes when the expected playbook really opened (or no playbook, for a direct answer) and a Haiku grader judges the plan against that playbook and your note. Each test times out after 3 minutes. The panel calls these routing tests, because they check the plan and not the work.

**Task tests** check the work. Open a finished tracked task and click **Save as a test**. Running the test does that task again from the same sources, and the Reviewer judges the first draft. Nothing is delivered. A task test takes a minute or two and needs the Reviewer.

**Run history** shows each run's pass count, the playbooks skill's git commit, its cost and its time, so you can see whether a playbook edit made the employee better or worse. A marketplace employee shows the will-bot version instead of a commit. Click a run for each test's result and reply. A run cut off by a restart shows as interrupted.

## Corrections and reviews

When you correct an employee, it calls `log_correction`. The correction goes into `corrections.md` in its working folder: the request, what it did, what you wanted, the playbook it belongs to and the playbook fix it suggests. If the playbook is one of its own, the correction is also saved as a test, with what you wanted as the pass criteria.

An employee can run its own tests with `run_my_tests`. A weekly review routine uses it, reads the week's corrections, and writes `reviews/<date>.md` in the working folder with a scorecard, failures by cause, and suggested playbook edits. Employees never edit their playbooks themselves; you paste in the edits you agree with.

When you correct a tracked task, the correction counts for the employee who did the work, and the saved test does that task again.

### Improvements

will-bot counts what goes wrong in tracked tasks. Counting uses none of your plan. A playbook appears under **Improvements** in the employee's details, and under **Needs you**, when either of these happens:

- The same check failed on the first draft in 3 or more of its last 10 tasks with that version of the playbook.
- You corrected work from the same playbook twice in 30 days.

Nothing more happens until you click **Write and test a fix**. The panel first shows about how many drafts and reviews that uses. will-bot then does this:

1. It writes a small edit to the playbook from some of the failed tasks.
2. It does up to two other past tasks again, 3 times with the current playbook and 3 times with the edit. The edit was not written from those tasks. The Reviewer judges both versions by the current checklist.
3. It saves the result in `suggestions/` in the working folder: the change, the reasons and the scores.

The result says **clearly better** only when luck is an unlikely reason for the difference (5% or less). Otherwise it says there is no clear improvement, that the edit is worse, or that there were too few tasks to test it. Testing stops at $20 at API prices, waits when your plan limit is reached, and goes on after a restart.

will-bot never edits a playbook. You make the edits you agree with. A suggestion that changes the playbook's own **Check** line says so, because that changes what the work is held to. A marketplace employee's playbook comes with will-bot, so its fix has to go into the will-bot repo.

**First drafts by playbook version** shows how often first drafts passed with each version, so you can see whether an edit helped with real work.

## Model router

A router employee picks its model for each message from your pstack role table, so one file drives both Claude Code and will-bot.

- **Classifier.** Before a message reaches the session, one small Haiku call picks the playbook the message calls for, if any, and sorts it into a task kind: trivial, everyday, investigation, feature, refactoring, bug-fix, perf-issue or judgment. It sees the message, the last two chat messages and the employee's list of playbooks, and runs with no tools, settings or saved session. So routing costs one small Haiku call per message for router employees. The employee shows as working while it routes.
- **Playbooks.** A playbook names a row of your role table in the lines at the top of its file, and requests that call for it run on that row's model. A playbook that names no row, or a row that doesn't exist, runs on Sonnet. The classifier knows when to use a playbook from its row in the table in the playbooks skill's `SKILL.md`, or else from its title.

  ```markdown
  ---
  role: judgment and prose
  ---

  # Build a report
  ```

- **No playbook.** Any ordinary request is "everyday" and runs on Sonnet. Trivial messages run on Haiku. Only a message that clearly calls for a harder kind uses the role table.
- **Role table.** Each kind maps to a role line in `~/.claude/pstack-models.md`: feature and refactoring to `feature, refactoring`, bug-fix and perf-issue to their own lines, investigation to `how explorer`, judgment to `judgment and prose`. The first model in the line picks Opus, Sonnet or Haiku, and an effort such as `@xhigh` is ignored. Fable runs on Opus, since Fable needs credits, and the saved pick says so. A missing file or line falls back to the installed pstack plugin's `models.json`, then to Opus. The file is read on every message, so edits apply at once.
- **Sticky.** A harder request upgrades the model at once. An easier one downgrades only when the message starts a new task: the classifier says it is unrelated to the recent chat, the last message is over 30 minutes old, or there is none. A message sent while the employee is working never downgrades, since that would also change the model for the work under way.
- **Failure.** If the classifier fails or takes over 8 seconds, the model stays as it was and the saved pick says "Router unavailable". Stop and Take over cancel routing, and the message is not sent.
- **Manual pick.** The composer's model menu picks Haiku, Sonnet or Opus for one message, for any employee. It skips the classifier and resets to Auto after sending. Auto means the router for a router employee and the configured model for anyone else.

The chat does not show which model was picked. Each pick and its reason are saved in the chat file, as an item of kind `route`.

## Task list

When an employee keeps a todo list with Claude Code's TodoWrite or TaskCreate and TaskUpdate tools, the list shows above the composer with a done count, for example "Tasks 3/7". Each task is marked done, in progress or pending. Only the employee's own list shows, not its subagents'. The list hides when it is empty, or when every task is done and the employee is idle. The chat file keeps the latest list for each Claude Code session. The tool calls themselves no longer show as activity lines.

## Dashboard

Click **Dashboard** at the top of the sidebar to see everything in one place:

- **Needs you:** drafts to approve, questions to answer, approvals, and reports that are blocked. The number beside Dashboard counts these and nothing else.
- **Waiting on others:** what someone outside the team owes you. **Draft reminder** puts a message in the employee's chat for you to check. It isn't sent until you send it.
- **Ready to use:** the latest 20 finished files. **X** takes one off this list; its file and its task stay. A backlog report shows its totals only while its export still passes the check.
- **Team activity:** what employees are working on, and the next routines.

A decision opens beside the page, with the draft, its checks and what happens if you approve. If the task changed after you opened it, your decision isn't applied and you see the new version first. If the page says it couldn't refresh, what you see may be out of date.

## Needs you

The roster starts with **Needs you** when there are open decisions or tracked items. Approval and question
cards come first; select one to open the chat it is in. Items waiting on you follow, with overdue items
first, then due dates, then newest. The first eight show initially; **+ n more** expands the list.
**Done** completes an item and **Dismiss** drops it. **Waiting on others** starts collapsed.

A task that waits for you is listed here too, but it is not a tracked item. It has no **Done** or **Dismiss**, because only
your decision on the task itself settles it. Select it to open the employee who has it.

A red number on an employee's picture counts what needs you: approvals and questions waiting in its chat, plus its
tracked items and tasks that need you. It drops as soon as you answer a card, decide on the task, or press **Done** or **Dismiss**. When you reply or
approve something, will-bot also reminds the employee to close any tracked item that settles.

Employees track decisions and actions as `needs_you`, outside replies as `waiting`, and promised work as
`doing`. Finished items become `done` or `dropped`. Ask the employee to change a title or due date.
There can be up to 300 open items, with at most 60 per employee. Closed items are kept for 30 days.

Waiting items get a check-back after three days, then every three days while still waiting. Overdue work
in progress gets one nudge per due date. Follow-ups use the same pause, billing, usage, busy and pending-card
checks as routines; blocked follow-ups wait for the next tick. Several items for one employee share one message.
Items waiting on you never start a run.

New items waiting on you, including items moved to `needs_you`, reach Telegram once you leave the Mac.
The phone's **Always** card setting sends them immediately. Clearing an item before delivery cancels the
notice. Updates, other statuses and follow-ups do not send phone notices.

## Routines

A routine is a saved message that will-bot sends to an employee on a schedule. Add one in the details panel with a name, what it should do, and a schedule.

- **Schedules.** Daily, Weekdays (Monday to Friday) or Weekly at a time, or every 1, 2, 3, 4, 6, 8 or 12 hours. Times are in your computer's local time and keep their clock time across daylight saving changes. "Every N hours" counts from the last run, or from when you created the routine.
- **Same as a message from you.** The chat shows "Routine · Evening summary", then the message. The router, approvals, questions and the task list behave as they do for any message. If the employee is working, the message joins the turn.
- **Only while will-bot runs.** The server checks every 30 seconds, so routines need will-bot running and the Mac awake. Run it in the background (below) so it is always up while you are logged in. A run that came due while will-bot was stopped or the Mac slept runs once as soon as will-bot is back, and the employee is told it is running late. A backlog never runs more than once.
- **Keeping the Mac awake.** While at least one routine other than Dr Egg's checkup is enabled, will-bot keeps your Mac awake while plugged in so routines run on time. It stops when no other routine is on. On battery or when you close the lid, the Mac sleeps as normal.
- **One server runs routines.** A lock in `data/scheduler.lock` lets only one will-bot server run them, so a second copy (for example a dev server) cannot fire them twice.
- **Skips.** A routine does not run while you have taken over the employee, while the employee is working for the Chief, while the employee has a pending approval or question card, while a plan limit with a known reset time holds, or while a billing variable is set. The row says why, and the routine waits for its next time.
- **Run now** sends it at once through the same checks except the pending-card skip and leaves the schedule as it was. The switch turns a routine off without deleting it.
- **History.** Each routine keeps its last 20 runs: when it ran and how it went, or why it was skipped.
- **Results.** The row says how the last run went: working, needs you, finished, failed with the reason, or stopped. Finished means the employee answered without an error and every tracked task it gave out in that turn is done. An answer alone is not enough while such a task is open. It does not say whether the work is good. When will-bot can't tell, for example because another message came in before the answer, History says so.
- **Prechecks.** A routine can have a shell command that runs in the employee's folder before each scheduled run. If it succeeds, the routine runs. If it fails, that run is skipped and no conversation starts, so a routine with nothing to do costs nothing. A command that can't run at all (not found, timed out) shows as "Skipped: the precheck couldn't run" with its output. Run now ignores the precheck.
- **Watch mode.** Tick "Watch" under a precheck and the routine runs only when the command's output changed since the last check, for example a feed, a file listing or `gh pr checks`. The first check saves the output as a starting point. The employee gets only the new lines, marked as information rather than instructions. Changes to blank lines alone don't count. A watch turns itself off after 5 runs in a row with no reply from you, and only you can turn it back on. will-bot keeps the last 16 KB of output in `data/routine-watch.json`.
- **Roster.** An idle employee with a routine on shows the next one, for example "Idle · next: Evening summary 6 PM".
- **Employees make their own.** Ask an employee to automate something and it creates the routine itself with its `list_routines`, `create_routine`, `update_routine` and `delete_routine` tools, without an approval card. The one exception: setting or changing a precheck command shows a card with the exact command, since it will later run without asking you. The chat logs each change, for example "Scheduled 'Email-to-tracker sync' · Every day at 12:00 AM", and the panel and roster update. An employee manages only its own routines; the Chief can also manage its teammates'. Subagents cannot use these tools.
- **Session schedules are redirected.** Claude Code's own `CronCreate`, `CronDelete`, `CronList` and `ScheduleWakeup` live inside one session, and will-bot closes idle sessions, so those jobs would be lost. will-bot denies them and points the employee to its routine tools instead.

## Activity details

An employee's steps are folded into one line in the chat, for example "3 steps". Click it to see them. Each step opens to show what the tool was given and what it returned: the shell command, the file path, the URL, or the MCP tool input. Edits and writes show removed lines with `- ` and added lines with `+ `. A failed call is marked "Error". Input and output are each cut to 4,000 characters at a line break and saved in the chat file.

## Questions and plans

- **Approvals.** When Claude Code would ask you before a tool call, the chat shows a card worded like Claude Code's own prompt, with the tool input underneath. Approve runs it once. Deny tells the employee you said no.
- **Questions.** When an employee uses AskUserQuestion, the chat shows each question with its options: buttons, or checkboxes for multi-select, plus an Other field. Send answers returns them to the session. Multi-select answers are joined with commas.
- **Plans.** When an employee leaves plan mode, the card shows the plan. Approve lets it start. Keep planning sends it back to plan more.

A card shows in the chat where you gave the work. If you asked the Chief of Staff and it passed the work on, the employee's approvals and questions come up in the Chief's chat, under that employee's name, and your answer goes straight to the employee. It also sends its result back to the employee who passed the work on. The employee's own chat only notes what was asked and answered. Write to the employee directly and its cards are in its own chat again.

Employees also use question cards whenever they grill or interview you, with the recommended answer first.

An unanswered question expires after 4 hours. An unanswered approval or plan expires after 4 hours when a phone is paired, or 10 minutes otherwise, and counts as a no. Cards live in server memory, so restarting the server expires them.

## Phone (Telegram)

Answer approval cards and questions from your phone through a Telegram bot you create. will-bot polls Telegram, so no port opens on your Mac.

- **Pair.** Create a bot with @BotFather, paste its token on the Phone screen (bottom of the roster), press **Get pairing code**, and send the `pair 123456` line to your bot. Codes last an hour, and wrong codes lock pairing for an hour after five tries. Only the paired chat is obeyed.
- **Cards.** Approvals arrive with Approve and Deny buttons, and questions with one button per option. A tap does exactly what the web card does, and the message updates to show the result. Typing an answer sends a new message to the current employee instead of answering the question card; use the buttons.
- **Only when you're away.** Cards wait while you use the Mac and go to the phone after 3 minutes with no keyboard or mouse input. A card answered at the Mac never goes out. **Send right away, even when I'm at the Mac** turns this off.
- **Privacy.** By default a card sends only its one-line action. **Include approval details and body** adds the rest. Questions, and messages you ask employees to send, always go in full.
- **Texts on request.** Ask an employee to "text me when you're done" and it uses its `message_phone` tool. The same tool carries full replies to phone texts, up to 12,000 characters, split across Telegram messages.

- **Chat.** Text the paired bot to talk to the Chief. `/to <name>` switches employee (a unique name prefix works too). `/who` lists employees and your current target; `/help` shows the commands. The employee answers phone texts with its `message_phone` tool; chat replies are never forwarded automatically. Mac conversations and routine reports stay on the Mac unless you ask for a text or a routine instructs the employee to send one.
- **Busy employees.** Your text joins the employee's conversation even while it is working, with a note to answer through `message_phone`. Phone messages show “From your phone” in chat. Routines are skipped while their employee waits on an approval or question card.
- **Time to answer.** Cards wait 4 hours when a phone is paired, or 10 minutes otherwise.

## Usage meter

The bottom of the roster shows how much of your Claude plan is used.

- **Source.** Every model call reports the plan's rate limits, from employees and from the router's classifier. There is no way to ask on demand, so the meter shows what the latest call reported. It reads "Usage shows after the first message." until then.
- **Rows.** "5-hour" and "Weekly" each show a bar, a percent and the reset time. The bar turns amber at 70% and red above 90%, with "Getting close", "Almost out" or "Limit reached" in text. "Updated 3 min ago" says how old the numbers are. The narrow roster shows one ring; its label reads the full status.
- **Limit reached.** When a call is refused, or a turn fails with Claude Code's "You've hit your 5-hour limit" error, a banner across the chat says when employees can work again, and Send is off until then. Stop and Take over still work. If the reset time is unknown, the banner shows but Send stays on.
- **Updates.** The UI asks `GET /api/usage` every 15 seconds while an employee is working, every 60 seconds otherwise, and when a turn ends.

## Where data lives

Everything is plain files in will-bot's data folder, written `data/` in this guide. Where it is depends on how you run will-bot:

- **Background service, new install:** `~/will-bot-data`.
- **Background service, install that already had `data/` in the code folder:** that same folder. It isn't moved, because Claude Code ties each conversation to its folder path.
- **`npm run dev` or `npm start`:** `data/` in the folder you run it from, so a second checkout has its own team.

`npm run background -- status` prints the folder in use. To choose another, set `WILLBOT_DATA` to an absolute path when you run `npm run background -- install`. That does not move existing data.

If you work for more than one client, give each its own data folder, made for that client before the first start. See [One workspace per client](client-workspaces.md).

- `data/bots.json` holds the employee list and settings. Files from older versions still load; settings they lack get their defaults.
- `data/chats/<id>.json` holds each transcript and the Claude Code session id used to resume it.
- `data/chats/<id>/` holds an employee's past chats, one file each.
- `data/sessions/<id>/` holds a copy of the Claude Code conversation behind each chat, so an old chat can still be continued after Claude Code deletes its own copy (after about 30 days without use).
- `data/memory/<id>.md` holds each employee's memory, one `- YYYY-MM-DD: note` line per entry. You can edit it in the details panel, and employees add to it with their `remember` tool.
- `data/handbook.json` holds every version of the team handbook, up to the last 200.
- `corrections.md` and `reviews/` in an employee's working folder hold its logged corrections and weekly reviews.
- `data/evals/<id>.json` holds each employee's tests and its last 50 test runs. It sits outside the working folder, so the employee cannot read the expected answers.
- `data/workspaces/<id>/` is each employee's default working folder.
- `data/usage.json` holds the last plan usage, so a restart still shows it.
- `data/items.json` holds tracked items, due dates and follow-up bookkeeping.
- `data/routines.json` holds every routine with its schedule, precheck, next run and last outcome.
- `data/routine-watch.json` holds each watch routine's last output.
- `data/routine-runs.json` holds each routine's last 20 runs.
- `data/migrations.json` lists the one-time updates will-bot has made to your data.
- `data/telegram.json` holds the Telegram bot token, the paired chat and the card settings.
- `<working folder>/.will-bot/handoffs/` holds the handoffs an employee wrote when a chat grew too long.
- `<working folder>/.will-bot/attachments/` holds the files you attach. will-bot never deletes them.

## Safety

Employees run with your Claude Code permissions and settings, exactly like a Claude Code session. Will-bot adds no extra restrictions beyond take-over, the billing guard and the rules for its own tools.

- **Permission mode.** If your settings name a `permissions.defaultMode`, sessions use it. If they do not, sessions run in auto mode, as your desktop sessions do. Whenever Claude Code wants a human, the chat shows the card.
- **Take over.** A PreToolUse hook denies every tool call from a paused, retired or deleted employee, including one working inside the Chief's session. It also denies the Chief's delegation to one of them.
- **Will-bot's own tools.** Only the employee you are talking to can use `remember` and `message_teammate`. No subagent can, whether a teammate or a generic one, because a subagent may be acting on what it read.
- **Quoted data.** Other employees' names and jobs reach a prompt only as quoted data, never as instructions.
- **Dr Egg only watches.** He gets a fixed list of tools, checked again on every call, so a tool added to Claude Code later is refused until will-bot allows it.
- **Plan files.** A plan card reads the plan file only from Claude Code's `plans` folder (`~/.claude/plans`, or under `CLAUDE_CONFIG_DIR`), after resolving links, and only under 200 KB. Otherwise it shows the plan text or the tool input. Every card's text is cut to 8 KB.
- **Plan billing only.** Employees refuse to run while `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, or `CLAUDE_CODE_USE_FOUNDRY` is set, or while an `apiKeyHelper` is configured. The check covers the server's environment and the `env` block of your Claude Code settings: user settings, plus the project and local settings of the employee's folder. The banner checks your home folder's settings and names what it found. The app only checks whether these are set and never reads their values.
- **Environment.** Sessions get the server's environment, as your terminal would give it to `claude`, minus the billing variables and the ones Next and npm set for the server itself (`NODE_ENV`, `NODE_OPTIONS`, `PORT`, `INIT_CWD`, `npm_*`, `NEXT_*`, `__NEXT_*`, `TURBOPACK*`). So SSH agent, proxy and tool variables reach employees, and so does any secret in the shell that starts the server.
- **Localhost only.** The server binds to 127.0.0.1. API requests with a foreign `Host` or `Origin` header are rejected, which blocks DNS rebinding and cross-site posts. So is any API request a browser marks `Sec-Fetch-Site: cross-site` or `same-site`, and any write it marks `none`. API responses carry `X-Content-Type-Options: nosniff` and `Cross-Origin-Resource-Policy: same-origin`. Write requests must be `application/json`; attachments upload as base64 in JSON for that reason, and the body limit is raised to 28 MB to fit a 20 MB file.
- **Names.** An employee name is 1 to 40 characters, cannot start with `-`, and cannot hold control characters. The folder picker passes the name to `osascript` behind a fixed first argument, so it is always text, never script. One picker opens at a time.
- **File modes.** will-bot writes its data files with mode 0600 and creates its data folders with mode 0700. Files and folders made before this keep their old modes.

## Known limits

- Teammates run inside the Chief's session. They cannot use `remember` or `message_teammate`, and their shell commands start from the Chief's folder.
- Stopping or taking over a teammate that is working for the Chief also stops the Chief's turn.
- Sessions load your plugins, and their startup hooks add text to every session's prompt, which costs plan usage.
- Your user settings load, so an `env` block in `~/.claude/settings.json` reaches every employee. A billing variable there stops every employee.
- Connected tools in the details panel come from a check that starts your Claude setup without a prompt. It takes a few seconds and is cached for 10 minutes.
- If a saved Claude Code session disappears from `~/.claude`, will-bot starts a new conversation, says so in the chat, and sends your message there.
- Stop with a message still queued behind the turn closes the session so that message never runs. The next message resumes the conversation.
- When an employee is deleted for good, tasks of others that used its work are kept, but the part it made can't be opened from them.
- Routines run only while the will-bot server runs. Nothing wakes the computer for them.
- The folder picker is a macOS dialog on the computer running the server.
- No group channel or "teach a task" yet.
