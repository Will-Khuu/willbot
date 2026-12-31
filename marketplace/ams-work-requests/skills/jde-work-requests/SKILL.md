---
name: jde-work-requests
description: The work request CSV for JD Edwards, field by field, plus the script that sends it and what each of its answers means. Load it before writing, checking or sending a work request file.
user-invocable: false
---

# The work request file

`scripts/jde_create_wr.py`, beside this file, sends the CSV to JDE. Run it where it is, only as the playbooks say. Never copy or change it.

What AMS confirmed in `.agents/work-request-context.md` beats this page. The orchestration has the last word on every rule here.

## The columns

`work-requests-template.csv` in your working folder is the layout. Copy its header row exactly: the same names, in the same order. Never add, rename or drop a column.

| Field | Rule |
|---|---|
| Type | `Corrective`, `EHS` or `Reactive`, spelled like that. JDE turns them into its own codes |
| Equipment number | Up to 26 characters. Copy it exactly, with any leading `*`, zeros or spaces inside it. JDE uses a leading symbol to tell which kind of number it is |
| Description | Up to 30 characters. It is what people see in lists, so name the fault: "Pump seal leaking" |
| Contact | Up to 40 characters |
| Problem | Up to 80 characters. What was seen, where and since when |
| Dates | `YYYY-MM-DD`. JDE converts them |

## What the types mean

Use these unless the context file says otherwise. Don't ask the user to define them.

| Type | Use it when |
|---|---|
| `Reactive` | It has stopped or can't wait. It needs fixing now |
| `Corrective` | It still works but needs a repair that can be planned |
| `EHS` | Environment, health or safety: someone could get hurt, or something harmful could escape |

Unless the context file says otherwise, the contact is the person reporting the fault, and the date is the day it was noticed.

## Writing the CSV

- Write it with code, using Python's `csv` module and `encoding="utf-8"`, so commas and quotes inside a text can't move it to another column.
- Read files with `encoding="utf-8-sig"`, but never write with it. It puts a hidden mark before the first column name, and the orchestration may then say that column is missing. Excel's "CSV UTF-8" adds the same mark.
- Read a spreadsheet or CSV as text. Otherwise leading zeros disappear and dates change. A value like `6.44E+04` or `########` was already damaged by Excel: ask for the original.
- A date like 03/04/2026 can be March or April. Ask, unless other dates in the same source settle it.
- Keep a text on one line.
- If a text is too long, suggest a shorter one. Never cut it off without saying so. Put the detail that doesn't fit in Problem.
- One row is one work request. Two faults on one machine are two rows only if the user wants two work requests.

## Duplicates

JDE skips a row that matches an open work request or another row in the file. That is a safety net, not a plan: a small change in the wording can get past it. Compare the new rows with each other and with the files already in `requests/`.

## What the script answers

| It says | It means |
|---|---|
| A summary and a line per row | JDE answered. Each row's status counts, not the summary alone |
| "Nothing was sent to JDE" | Nothing was created. The same file can be sent |
| "Check the user and password", "permission" or "server address" | JDE refused the call. Nothing was created. The same file can be sent |
| "Work requests may have been created" | Nobody knows yet. Use the Check an unclear send playbook |
| "was already sent" | JDE may have received this file before. Never delete its `_sent.txt` to get around this |

Row numbers in JDE's answer may count the header as row 1. Match a result to its row by the text as well as the number.
