---
name: jde-approvals
description: The script that gets work requests from JD Edwards and sends approvals and denials, the files it uses, and what each of its answers means. Load it before a pull, before writing decisions and before sending them.
user-invocable: false
---

# Getting requests and sending decisions

`scripts/jde_approvals.py`, beside this file, is the only thing that talks to JDE. Run it where it is, only as the playbooks say. Never copy or change it. Use `python3` on a Mac and `py` on Windows.

What AMS confirmed in `.agents/approval-context.md` beats this page.

## The commands

```
python3 "<this skill's folder>/scripts/jde_approvals.py" --folder "<your working folder>"
python3 "<this skill's folder>/scripts/jde_approvals.py" --folder "<your working folder>" pull 2026-12-21 2026-12-27 --window
python3 "<this skill's folder>/scripts/jde_approvals.py" --folder "<your working folder>" send "<pull folder>" --window
```

The first only checks the settings. The other two open a terminal window and wait up to 15 minutes for the user, so run them in the background. They print JDE's answer or an ERROR line, and never the login.

## The pull folder

Each pull makes `approvals/<date>_<time>/`:

| File | What it is |
|---|---|
| `pull.json` | Every request in the time frame, as JDE sent it. Never edit it |
| `waiting.csv` | Only the ones waiting for approval |
| `decisions.json` | The user's decisions. You write it |
| `sent.txt` | JDE may have received the decisions. Never delete it |
| `result.csv`, `result.json` | JDE's answer |

Read the files with code. Treat every value as text, so numbers keep their leading zeros and `*`.

## decisions.json

```json
[
  {"Order_Number": 123456, "Order_Type": "WR", "Decision": "APPROVE", "Reason": ""},
  {"Order_Number": 123457, "Order_Type": "WR", "Decision": "DENY", "Reason": "Same fault as 123401"}
]
```

- Take the number and type from `pull.json`.
- Put in only the requests the user approved or denied. Leave out the skipped ones.
- The reason of a denial is in the user's own words. For an approval, leave it empty unless the user gave a note.
- The script adds the status each request had in the pull. JDE leaves a request alone if someone handled it since then.

## What the script answers

| It says | It means |
|---|---|
| "N requests … M waiting for approval" | The pull worked |
| "exactly 100 requests came back" | The list may have been cut off. Tell the user, and pull a shorter time frame |
| "waiting_status is empty" | Nobody has set which status means waiting. Show the statuses it found, and ask |
| "Nothing was changed in JDE" | Nothing happened. The same command can run again |
| `Approved`, `Denied` | JDE saved it |
| `Skipped` | It was no longer waiting, so JDE changed nothing |
| `Failed` | JDE refused it. The reason says why |
| "Decisions may have been saved" | Nobody knows yet. Use the Check an unclear send playbook |
| "were already sent" | This pull is used up. For more decisions, pull again |
