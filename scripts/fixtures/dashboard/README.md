# Test scenes for the dashboard

Runs the real will-bot server on made-up data, with a scripted stand-in for Claude. It never calls Claude, uses the network or starts other programs, and it refuses to run on a folder that `seed.mjs` did not make.

```sh
npm run build
node scripts/fixtures/dashboard/run.mjs --scene busy     # or cleared, empty; --port 3117
```

It prints the address and the data folder. Ctrl-C stops the server and leaves the folder. Seed a new scene each day, because dates are set from the day it is made.

| Scene | What is in it |
|---|---|
| `busy` | Exactly 3 decisions: an invitation (second draft), a report on an incomplete export, and a live question. Also 2 waiting commitments (one due today), a running task with a part given to someone else, 3 finished files with the North Mill report (5 overdue, 2 ready, 9 hours), and 2 routines that start tomorrow at the earliest. |
| `busy --extra` | 8 decisions. Adds an ordinary item, a waiting task without a linked item, two tasks with the same title, a waiting task older than 35 finished ones, and Builder Bot. |
| `cleared` | The same without decisions: the invitation was sent back once and then approved, and the blocked report was cancelled. |
| `empty` | A new installation. |

The running task never finishes. For up to 30 seconds after a start its employee looks idle, until will-bot picks the task up again.

## Say this in a chat

| Message contains | What happens |
|---|---|
| `scene approval` | Asks to send an email, then says what you decided |
| `scene plan` | Shows a plan to approve |
| `scene question` | Asks two questions, the second with several answers |
| `scene teammate` | Builder Bot asks in the Chief of Staff's chat (needs `--extra` or `empty`) |
| `scene stream` | Writes messages and steps for a minute |

Anything else gets a short reply. When you ask for changes to the invitation, it comes back with a line that says it was revised.

## Break something

Use the data folder that `run.mjs` printed:

```sh
node scripts/fixtures/dashboard/break.mjs dashboard --data <folder>   # items.json can't be read
node scripts/fixtures/dashboard/break.mjs export --data <folder>      # the finished report no longer matches its export
node scripts/fixtures/dashboard/break.mjs restore --data <folder>     # puts everything back
```

`dashboard` also breaks `/api/bots` and `/api/items`, which read the same file. Change nothing in the app until you restore it. After `export`, the report page answers 404.

`tasks.mjs` holds the scripted drafts, by file name.
