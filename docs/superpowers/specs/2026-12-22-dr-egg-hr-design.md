# Dr Egg as HR

Date: 2026-12-22. Status: approved by William on 2026-12-22.

## Goal

Dr Egg stops hiring and watches the health of the other employees. He reports problems once a week and suggests fixes. You can also ask him "how's the team doing?" at any time. He never changes, pauses or removes anyone.

Decided by William:

- Hiring moves to the marketplace, where only he publishes.
- The hire tool and the Can hire setting are removed for everyone. Custom employees already on a team stay as they are, but nobody can create a new one. A new employee, even a private one, must first be in the public marketplace.

This work is built only after the marketplace (PR 32) is merged into main. Until then Dr Egg keeps hiring.

## How the checkup runs

Three ways were considered:

| Approach | Result |
| --- | --- |
| **A routine with a built-in check (chosen)** | Code checks the team first. Dr Egg is called only if there is something to report. It shows in his Routines panel, so you can move it, turn it off or use Run now. |
| A routine that asks him to read the data files | No new code, but a model call every time, even for a healthy team. William's own Dr Egg does this daily today. |
| A separate health page | Shows status without him, but it is a second place to look and more to build. It can be added later on the same checks. |

The routine is **Weekly checkup**, Mondays at 9:00 AM.

1. When it is due, will-bot applies its usual checks, such as a paused employee or a reached plan limit.
2. Code runs the health checks. This makes no model call.
3. If nothing needs reporting, the run is recorded as "All well" in the routine's history, or as incomplete if something couldn't be checked. Nothing is sent and no session opens.
4. Otherwise the findings go to Dr Egg with the routine's prompt. He writes a short report in his chat.

**Run now** follows the same steps, so it also costs nothing for a healthy team. Today Run now skips prechecks, so this routine needs its own path.

The checkup alone doesn't keep the computer awake, unlike other routines. If the computer was asleep, it runs on waking.

Each routine gets a new stored field, `check`, which is `null` or `'team-health'`. Only will-bot sets it. It is not in the routine form, the routine tools or the API's input.

## The health checks

A new `src/lib/health.ts` holds the rules as pure functions: a snapshot of the team and the current time go in, and a list of findings comes out. A separate `src/lib/healthData.ts` reads the files. Every other employee is checked, including the Chief.

| Check | Reported when |
| --- | --- |
| Routine failed | Its last 2 runs could not run the precheck, or ended in an error in the chat |
| Routine keeps being skipped | Its last 3 scheduled runs (2 for a weekly one) were skipped because of a pause, the plan limit, a waiting card, work for the Chief or an API key |
| Routine turned itself off | A watch stopped after 5 runs with no reply |
| Errors | 2 or more errors in the chat within 7 days, outside routines |
| Cards left unanswered | 2 or more approvals or questions expired within 7 days, or a Needs-you item has been open for more than 7 days |
| Test scores falling | On tests that are in both of the last two finished runs, 2 or more fewer passed, or the same test failed in both |
| Repeated corrections | 3 or more in 30 days, or 2 for the same playbook |
| Account needs sign-in | An account its marketplace entry requires needs sign-in or isn't set up |
| Plugin missing | Its marketplace entry is no longer in the catalog |
| Folder missing | Its working folder no longer exists |
| Unused | No messages of any kind and no enabled routine for 21 days. The Chief is exempt |

Details that matter:

- **"Ran" does not mean "worked".** The routine history records a run as "ran" once its message is sent. A turn that then fails leaves only an error in the chat. The check therefore also looks for an error between a routine's message and the next one.
- **Normal skips are not problems.** "Nothing to do" and "nothing new" never count.
- **Expired cards are approximate.** A card also expires when its session is closed, which is why one alone isn't reported.
- **Accounts cover marketplace employees only,** because only they list the accounts they need. The check starts Claude Code without sending it a message, as the Plugins view does. If it can't finish, the result says accounts were not checked. It never counts as healthy or as a problem.
- **A file that can't be read** is reported as "couldn't check", and the other checks continue.

Each finding has the employee, the kind, the date it started, the facts and a suggested fix. The fixes are fixed text naming the real button or setting, so Dr Egg doesn't invent one. Error text is cut to 200 characters. Findings contain no chat messages.

### What starts a weekly report

A report is sent when a finding is new in the last 7 days, or when something is broken now: a routine, account, plugin or folder. Once a report is being sent, it includes every finding. An unused employee therefore causes one report, not one every week.

## What Dr Egg can and can't do

He gets one new read-only tool, `team_health`, which returns all current findings. He uses it when you ask about the team.

will-bot enforces "never changes anyone" by allowing him only a fixed list of tools. He doesn't get:

- anything that runs a command or writes a file, since employees are stored in files
- the Agent tool, whose copies could do the same
- `message_teammate`, since a message makes another employee act
- a browser or other local MCP server, which could open will-bot itself
- routine prechecks, which are shell commands

He keeps memory, chat history search, his own routines and tracked items, reading files and web search. Reading outside his folder still asks you first. The cost is that he can no longer do general work such as writing files.

Your connected accounts still load for him, as for every employee. They can't change employees.

The Chief gives him work by message, as with marketplace employees, instead of running a copy of him where these limits would not apply.

His HR instructions come from code, for the employee with the id `egg`, and win over his job text. No other employee can have that id. Renaming him changes nothing.

His new default job:

> HR for the team. Checks how the other employees are doing, tells me what is wrong and suggests a fix. Never changes, pauses or removes anyone. Talks casually, a little mad-scientist, in short lowercase messages.

## Removing hiring

Removed: the `hire` tool with its card, prompt lines and guard rule, the Can hire switch, the `hire` field in `types.ts`, `store.ts` and the API, and the custom-job path in `hire.ts`. `hire.ts` keeps only hiring from the catalog. Asked to hire, Dr Egg points to the **+** button.

A stored `hire` value is ignored and disappears at the next save. No data step is needed for it.

## Existing installs

One step runs at server start, in the process that holds the scheduler lock. It records completion in `data/migrations.json`, so it happens once.

1. **Job.** will-bot has shipped three versions of Dr Egg's job. If the stored job exactly matches one, it is replaced. Anything else was edited and is kept word for word.
2. **Checkup.** The Weekly checkup routine is added, switched on, with a fixed id so a repeat can't add a second. If you delete it later, it stays deleted.
3. **Message.** One fixed message in his chat explains the new role. It makes no model call. If his job was edited, the message says so and includes the new job to paste in if wanted.

If you removed Dr Egg, nothing is added and he doesn't come back. New installs start with the new job and the routine, and no message.

William's own install has an edited job and a daily "Employee health check" routine. Both are kept. He can turn the daily routine off once the weekly one is working. It reads the data files directly, so it may ask for approval more often without Bash.

## Testing

- **Unit:** each check just below and at its limit, what starts a report, a failed account probe, an unreadable file, and routines that "ran" but failed.
- **Migration:** all three shipped jobs, an edited job, a removed Dr Egg, a second start, a stop partway through, and a deleted routine staying deleted.
- **Limits:** each removed tool is refused, and `team_health` changes no files.
- **Scheduler:** a healthy team sends nothing, for both a scheduled run and Run now. A problem sends one message.
- **In the app,** on a spare port with its own `data/`: a healthy checkup, a report from a planted failure, "how's the team doing?", a request to pause someone being declined, and an old install being updated.

## Out of scope

- A health page or badges in the sidebar
- Reports to the phone. A user can add this to the routine's prompt
- Plan usage, except where it makes routines skip
- Accounts for custom employees
- Fixing problems, even with approval

## Docs to update

The guide's starter employees, per-employee settings, routines and files sections, the README's three lines about Dr Egg hiring, and the changelog.
