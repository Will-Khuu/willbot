# Willbot V2: agent orchestration plan

**Status, 2026-12-27:** All 8 steps are built and tried in a test copy of the app. The Windows build is not checked.

**Step 8 result:** a task shows everything passed on below it, with times, tokens and what ran side by side. When it ends, code compares its records with its workflow (`trace.ts`). The tests plant wrong employees, wrong steps and wrong endings, and it catches each one. It raised nothing on 55 earlier live tasks. A routine shows how its last run went, including the tracked tasks it gave out. In a live run it went from working, to its task under way, to finished.

**Step 7 result:** the write, check, review and revise loop is now data (`STANDARD` in `graph.ts`). Over 40,000 random runs, 372,988 decisions were the same as the old code's. One case was left out because it changed on purpose: when the budget ran out before anything was written, the next try is a first draft, not a revision. A playbook can name its own workflow, and one with a mistake is refused before it starts. In a live run on made-up facts (`scripts/eval-workflow.mjs`) two parts were written side by side, joined once, and went into one file after approval in the app. Both parts used up their three drafts and were accepted by the script, because the facts named no customer problem and no link, which AMS Marketing's checklist asks for. Rerunning numbers for AMS Reporting is not covered: code steps only check limits and join files.

**Step 6 result:** unassigned tasks went to the right employee, or to the user, 52 of 52 times (`scripts/eval-routing.mjs`). Side by side on 12 made-up tasks each, first drafts did no worse than on Step 5: 5 of 12 passed and 536 of 576 points, against 4 of 12 and 530, with 174k and 175k tokens per task (`scripts/eval-context.mjs`). In a live task AMS Marketing asked AMS Reporting for a report and used it (`scripts/eval-help.mjs`), but the report had to be accepted by hand: AMS Reporting's checklist needs a script that reruns the numbers, and a tracked task can't run commands. Until that is settled, tasks for AMS Reporting end with the user.

**Step 5 result:** the same 6 made-up tasks, before and after: 3 of 6 first drafts passed and 266 of 288 points both times, with 213k tokens per task before and 162k after (`scripts/eval-context.mjs`). Two token ideas listed for Step 5 are not built, because both change chats and no saved test covers chats: not moving a chat to a cheaper model when re-caching costs more, and starting fresh after a long idle gap.

Written 2026-12-27 against `origin/main` at `8424b93` (version 0.7.0).
Baseline: 486 tests pass, 3 Windows-only tests are skipped, typecheck passes.

## The short version

Employees already do real work well. What is missing is anything outside the model that knows a task exists. No code records that a task started, checks what came out, counts the attempts, or notices when a delegated task never comes back.

The plan adds a small engine, in code, that owns those four things for **tracked tasks**. Ordinary chat stays as it is. The marketing workflow comes first, end to end, then an improvement loop that turns repeated failures into better playbooks. The general graph engine comes after that.

## 1. What happens today

| Step | Where | What it does |
|---|---|---|
| Receive | `sendMessage`, `src/lib/agent.ts:1155` | Saves the message, queues it per employee |
| Choose model | `chooseRoute` in `agent.ts`, `classify.ts`, `router.ts` | One Haiku call picks the kind of task and playbook, which set the model |
| Run | `open`, `agent.ts:445` | One long-lived Claude Code session per employee |
| Context | `employeeBlock`, `agent.ts:106` | Job, whole handbook, all memory, team list. Skills and playbooks load on demand |
| Delegate, route 1 | Agent tool, `agentDefinitions`, `agent.ts:275` | Teammate runs as a subagent inside the Chief's session. Custom employees only |
| Delegate, route 2 | `message_teammate`, `agent.ts:226` | Message lands in the teammate's own chat. Marketplace employees and everyone else |
| Verify and revise | `marketplace/ams-marketing/skills/playbooks/SKILL.md:16` | A sentence: "Fix every fail and run the checker again, up to 3 rounds" |
| Finish | `handle` in `agent.ts` | The turn ends without an error |
| Test | `evals.ts`, `evalRunner.ts` | Grades a plan, see below |

### Root causes

1. **"Done" means the model stopped talking.** Nothing checks that a file exists or that a check passed.
2. **The three-round loop is only an instruction.** The model starts the checker, counts the rounds and reads the verdict. If it skips a round, nothing notices. Nothing records the attempts.
3. **Delegation to marketplace employees returns an acknowledgement.** `message_teammate` answers "Delivered to …" (`agent.ts:248`). A result comes back only if the teammate chooses to send one. AMS Marketing always takes this route, so the milestone workflow cannot work reliably today.
4. **Tests grade intentions.** The test prompt says "Don't do the work" (`evals.ts:39`), the employee gets read-only tools (`evalRunner.ts:20`), and the grader is asked to "Grade an assistant's plan" (`evals.ts:50`). Whether the right playbook was opened is checked in code, and that part is sound.
5. **A restart loses work in progress.** Sessions, pending cards, delegations and the message-chain limit live in memory (`runtime.ts`).
6. **A routine is logged as `ran` when its message is sent** (`scheduler.ts:169`), before any work happens.
7. **Cost is recorded only for tests.** The live session ignores the cost and token counts the SDK reports.

## 2. Your spec against the code

| Capability | Today | Plan |
|---|---|---|
| Identity, job, memory, folder, model | Exists | Reuse |
| Skills and playbooks, loaded on demand | Exists | Reuse |
| Manager and reporting lines | Only a "chief" flag | Add `managerId` |
| Evaluation criteria per employee | Exists as text in `verify.md` | Make it readable by code |
| Context selection | Partial: the handbook and all memory always go in | Select per task and record it |
| Explicit assignment | Exists through chat | Add a tracked version |
| Capability-based routing | Partial: picks a playbook within one employee | Extend across the team |
| Result returned to the parent | Agent tool only | Build |
| Circular delegation | Partial: limit of 6 messages in a row, in memory | Build a real ancestor check |
| Run state, attempts, recovery | Missing | Build |
| Bounded loop in code | Missing | Build |
| Learning from repeated failures | Partial: your corrections are logged and can become tests, but reviewer failures are not used | Build |
| Workflow graphs | Missing | Build after the improvement loop |
| Artifacts as records | Missing: files in `drafts/` | Build |
| Evaluation of finished work | Missing | Build |
| Human review | Partial: cards, and Needs-you items that survive restarts | Reuse Needs-you items |
| Trace | Partial: chat shows tool calls, shortened to 4,000 characters | Build |
| Usage limits, billing guard, pause, single-process lock | Exists | Reuse in the engine |

## 3. Approaches considered

| | Approach | Verdict |
|---|---|---|
| A | Keep the loop in the prompt and add SDK hooks that refuse to stop until a check passes | Smallest change, but state still lives in one session and a restart loses it. Can't express handoffs or parallel branches |
| **B** | **A small engine in will-bot. Each step is its own Claude Code run for that employee. Code decides what happens next and saves every change** | **Recommended.** Reuses the pattern `evalRunner.ts` already has |
| C | Adopt an outside workflow framework | New dependency, a second way to run agents, and more to install on every laptop. No clear benefit at this size |

## 4. Design

### Scope rule

A **tracked task** has a deliverable and goes through the engine. Everything else is chat and is untouched. The Chief starts a tracked task with a new tool, `assign_task`.

### Three layers

New files sit flat in `src/lib/`, matching the repo and its test command.

| Layer | Files | Depends on |
|---|---|---|
| Employee | `employee.ts` (contract), `taskContext.ts` (what this task needs) | Files only |
| Workflow | `workflow.ts` (graph types, validation, and one pure function that says what to do next) | Nothing |
| Execution | `runs.ts` (types), `runStore.ts` (SQLite), `engine.ts` (carries out decisions), `step.ts` (one Claude Code run), `artifacts.ts`, `checks.ts` (code checks), `judge.ts` (model checks) | The two above |

`workflow.ts` does no I/O, so every transition can be tested without a model.

### State

- **Run:** id, task id, parent run id, employee, workflow, status, brief, sources, attempt limit, budget, completion reason.
- **Step:** run id, node id, attempt, status, context used, session id, tokens, cost, duration, error.
- **Artifact:** step id, path, SHA-256, size. Each attempt's files are copied and never changed.
- **Evaluation:** artifact id, evaluator, verdict, and per criterion: pass or fail, score, evidence, deficiency, revision instruction.
- **Event:** append-only log that the trace is drawn from.

Run status is one of `queued`, `running`, `waiting_child`, `waiting_human`, `succeeded`, `failed`, `cancelled`. Each finished run has one completion reason: `passed`, `max_attempts`, `no_improvement`, `fatal_error`, `missing_information`, `budget`, `cancelled`.

**Storage: SQLite, built into Node.** A run, its step and its event must be saved together, which whole-file JSON can't do. `node:sqlite` worked without a flag on Node v24.22.0, the version both installers ship, so there is no new dependency. Existing JSON files stay as they are.

### The loop

```
draft -> code checks -> reviewer -> decide
  ^                                   |- pass ------------------> deliver
  |                                   |- fail, attempts left ---> revise
  +-----------------------------------+- anything else ---------> human review
```

- **Attempts:** 3 drafts in total by default, meaning 1 draft and 2 revisions.
- **No improvement:** the new draft is byte-identical, or every criterion that failed last time still fails.
- **Crashes** retry on a separate counter (2) and never use up a revision.
- **Limits per step:** time, turns and budget, all set through SDK options.
- **The employee's "done" is a claim.** The engine requires the file to exist, be non-empty and pass the checks.

### Evaluation

1. **Code checks run first** and are free: file exists, required sections, word limits, `[CONFIRM]` tags, only allowed tools used.
2. **The reviewer sees** the brief, sources, draft and criteria. It never sees the writer's explanation.
3. **Code computes the verdict** from the criteria. The reviewer's overall opinion does not count.
4. **Quotes are verified.** The reviewer must quote the draft and the source. Code checks that each quote is really there. An invalid review is retried once, then goes to a human.

**Criteria stay in your Markdown.** The numbered list in `verify.md` becomes the reviewer's criteria. Code checks go in the playbook's frontmatter, which will-bot already reads for `role:`. There is no editor in the app.

### Delegation

- `assign_task` returns a run id. When the run ends, the engine itself sends the result and file link to the parent. It does not rely on the employee remembering.
- An employee in the middle of a task can end its step by asking for help. The engine runs the child, then continues the parent with the child's result.
- A task is refused if the target is already in its chain of ancestors, or the chain is over 3 deep.
- `message_teammate` stays for conversation.

### The improvement loop

The revision loop fixes one draft. This slower loop fixes the playbook, so later tasks start better.

```
reviewer failures + your corrections -> repeats -> suggested edit
        -> test old against new playbook -> you approve -> next tasks
```

- **Repeats are counted in code:** the same criterion failing on the first draft in 3 or more of an employee's last 10 tasks with that playbook, or 2 corrections from you on the same playbook.
- **A suggestion is a Markdown diff** saved as a file with the failures behind it, plus a Needs-you item that links to it. There is no editor in the app.
- **The test is a comparison.** Saved tasks run with the current and the suggested playbook, 3 times each. Some of those tasks are kept out of the evidence used to write the suggestion, so an edit can't win by fitting its own examples.
- **You approve and make every playbook edit.** Employees never change their own playbooks or criteria. A suggestion that loosens a criterion is labelled as such.
- **Scores are tracked by playbook version**, so you can see whether an edit helped on real tasks.
- **Everything stays on that computer.** Collecting failures from coworkers' installs needs the HQ service and is out of scope.

### Token use

**Rule: a saving ships only if the work comes out just as good.** No weaker models and no skipped reviews to save tokens. A change that could affect quality must match today's results on the same saved tasks first.

Measured on one install from 2026-12-15, when long chats began resetting at 150,000 tokens. Shares are weighted by list-price ratios (cache write 2x, cache read 0.1x, output 5x), not split by model, so they only approximate plan usage.

| Where tokens go | Share of recent use |
|---|---|
| Routines | about 25% |
| Chats re-caching after more than an hour idle | about 13% |
| Chats re-caching after a model switch | about 5% |

A new session starts at about 40,000 tokens before any work. That is nearly half the cost of a typical routine run.

| Saving | Risk to quality | Step |
|---|---|---|
| Run the free code checks first, and call the reviewer only when they pass | None: the draft would be revised anyway | 3 |
| Turn off the playbook's own checker loop in tracked tasks | None: the engine runs the same criteria | 3 |
| Stop when a revision fixes nothing | None: it goes to you | 3 |
| Load only the tools a step is allowed to use | Low: check that results match | 3 |
| Don't move a chat to a cheaper model when re-caching costs more than it saves | None: it stays on the stronger model | 5 |
| Skip a routine run when a command shows nothing changed (prechecks exist today) | None if the command sees everything the routine does | Any time |
| Start fresh after a long idle gap | **Real: details can be lost.** Only if saved tasks score the same | 5, test first |

The trace shows tokens for each step, so every saving is measured before and after.

### Safety for the milestone

Steps are draft-only. They get file reading, skills, and writing limited to the run's own folder. They get no shell, browser, email or connected accounts.

## 5. Phases

Your phase numbers are in brackets. I moved the milestone forward, because your spec asks for one reliable workflow before a framework. Each phase ends with the full test suite, typecheck and a production build.

### Step 1. Durable runs [Phase 1]

- **Create:** `runs.ts`, `runStore.ts`, `artifacts.ts`, `step.ts`, `engine.ts`, and tests.
- **Modify:** `agent.ts` and `evalRunner.ts` (share one function that builds an employee's session options), `instrumentation.ts` (recover at start), `store.ts` (deleting an employee cancels its runs).
- **Accept when:**
  - A single-employee task produces a saved artifact and a complete record.
  - An employee that says "done" without a file is recorded as failed.
  - Killing the server mid-step and restarting it finishes the run, with no duplicate step.
  - Only the process holding the scheduler lock runs tasks.
  - The production build works with `node:sqlite` on Mac and in the Windows workflow.

### Step 2. Evaluate finished work [Phase 6, core]

- **Create:** `checks.ts`, `judge.ts`, a set of synthetic drafts with planted defects, `scripts/eval-live.mjs`.
- **Modify:** `skill.ts` (read criteria), AMS Marketing's `verify.md` and playbook frontmatter.
- **Accept when:**
  - Every planted defect is caught in 3 out of 3 live runs: unsupported claim, invented customer quote, missing call to action, over length, wrong audience.
  - A good draft passes in 3 out of 3.
  - A review with a made-up quote is rejected by code.

### Step 3. The marketing milestone [Phase 4, part of Phase 3, section 6]

- **Create:** `workflow.ts` with this one workflow, `assignTask.ts`, `marketplace/reviewer/`, a run API route, `Runs.tsx` (a plain trace panel).
- **Modify:** `agent.ts` and `guard.ts` (new tool), `Details.tsx`, AMS Marketing's `SKILL.md` (skip its own checker loop in a tracked task, to avoid a loop inside a loop).
- **Accept when**, in the running app with synthetic sources:
  - You ask the Chief for a post, and the reviewed draft arrives in the Chief's chat.
  - A planted poor first draft is caught, revised from structured feedback, and passes.
  - A brief that can't be met stops after 3 drafts and lands in Needs you.
  - A missing source stops with a question, not a guess.
  - The trace explains each of these outcomes and shows tokens per step.
  - A draft that fails a code check never reaches the reviewer.

**Checkpoint: you try it and decide whether to continue.**

### Step 4. Improvement loop [Phase 6, employee training from Phase 2]

- **Create:** `improve.ts` (find repeats, build and compare suggestions) and tests.
- **Modify:** `evals.ts`, `evalRunner.ts` and `types.ts` (tests that run the real task and grade the artifact), `learning.ts` (weekly review includes repeated failures), `health.ts`, `Tests.tsx`.
- **Accept when:**
  - A saved test runs the real task and grades the artifact. Existing plan tests still run, labelled as routing tests, and Dr Egg compares scores only between tests of the same kind.
  - With a planted playbook gap, the repeat is found, a suggestion appears, and the comparison shows the fixed playbook scoring higher on tasks it was not written from.
  - A useless edit is reported as "no clear improvement".
  - One-off failures produce no suggestion.
  - No playbook file changes without you.

### Step 5. Employee contract [Phase 2]

- **Create:** `employee.ts`, `taskContext.ts`.
- **Modify:** `types.ts` and `catalog.ts` (`managerId`, responsibilities, constraints, all optional), `agent.ts`.
- **Accept when:** every step records which instructions, playbook, skills, memory and feedback it was given, with versions. Unrelated memories and playbooks are left out. Existing employees load unchanged. Saved tasks score no lower than before, with tokens per task reported next to the score.

### Step 6. Routing and delegation [rest of Phase 3]

- **Modify:** `assignTask.ts`, `classify.ts`, `router.ts`, `teammates.ts`, `agent.ts`.
- **Accept when:** an unassigned task goes to the right employee on a saved test set, or asks when unsure. A failed child reaches its parent as a failure. A loop A to B to A is refused, also after a restart.
- **Then decide:** whether to retire Agent-tool delegation to teammates, leaving one tracked route.

### Step 7. Workflow graphs [Phase 5]

- **Modify:** `workflow.ts` and `engine.ts`: conditions, parallel branches, joins, tool nodes, human review nodes, retry and failure rules per node.
- **Accept when:** the marketing workflow runs as plain data with the same results. A graph with a missing node, an unreachable end or an unbounded cycle is refused before it starts. Two branches overlap in time and join once.

### Step 8. Full trace [rest of Phases 6 and 7]

- **Modify:** `Runs.tsx`, `scheduler.ts`, `evals.ts` (workflow checks: right employee, right transitions, right stop).
- **Accept when:** the trace covers parallel branches and nested delegation, and shows tokens and time per step. The workflow checks catch a planted wrong route and a planted wrong stop. A routine shows whether its work finished, not only that it was sent.

## 6. Tests

A scripted stand-in replaces only the Claude SDK. The engine, database, files and transitions are real. `switchChat.test.mjs` already works this way.

| Your required test | Step |
|---|---|
| Single-agent success, tool failure, state recovery | 1 |
| Artifact evaluation, poor-quality detection | 2 |
| Multi-agent success, result propagation, successful revision, maximum retries, missing information | 3 |
| Context inheritance, skill and playbook selection | 5 |
| Failed delegation, circular delegation | 6 (a basic refusal ships in 3) |
| Conditional transitions, parallel nodes | 7 |

Step 4 adds tests beyond your list: finding repeats, ignoring one-off failures, and never changing a playbook file.

Live model checks run through a separate command, because they use your plan. They never run in `npm test`.

## 7. Risks

| Risk | Guard |
|---|---|
| Changing `agent.ts` (1,280 lines) breaks chat | Step 1 only extracts the options builder. Existing session and Telegram tests must pass unchanged |
| Older versions can't read new chat entries after an update is undone | Add no new chat entry kind. Put an optional run id on existing entries, which older versions ignore |
| Tracked tasks use more of the plan | Budget per run, at most 2 steps at once, wait when the plan limit is reached |
| The reviewer is wrong | Code checks first, verified quotes, planted-defect set, human review at the limit |
| Employees learn to please the reviewer instead of doing better work | You approve every edit, comparisons use tasks the edit was not written from, and your corrections count as evidence |
| Comparing playbooks uses a lot of the plan (5 saved tasks means 30 runs) | Only starts when you ask. Shows the number of runs first and has a budget |
| Unattended steps can't ask for approval | Draft-only tools. A step that needs you stops and creates a Needs-you item |
| Handbook rules such as "wait for the user's OK" stall a step | Tracked steps get the same exception routines already have |
| Marketplace playbooks ship to every install | Playbook wording changes apply only inside tracked tasks |
| The company repo is public | Synthetic sources and fixtures only |

## 8. Decisions for William

1. **Which bot.** This plan targets the company bot (`Will-Khuu/willbot`). AMS Marketing, its `verify.md` and the three-round rule exist only there. The personal bot is not touched.
2. **Tracked tasks get will-bot's own logic.** Until now will-bot was only a UI on plain Claude Code sessions. This changes that for tracked tasks only.
3. **The Reviewer is a new marketplace employee.** It is read-only and uses the criteria of whoever wrote the draft.
4. **Order.** Milestone first (Steps 1 to 3), then a checkpoint, then the improvement loop (Step 4), then the rest. William asked for the improvement loop on 2026-12-27.
