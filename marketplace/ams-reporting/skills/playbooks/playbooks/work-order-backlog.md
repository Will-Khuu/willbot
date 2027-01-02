---
role: judgment and prose
report: work-order-backlog
checklist: verify-work-order-backlog.md
---

# Work order backlog

will-bot calculates this report from one export. You choose the export and explain the result. Never work out, estimate or repeat a number that isn't in the finished report.

**In chat**

1. **Settle four things** from what the user said: the site, the cutoff date, the name of the pull, and its environment. Ask only for what is missing. Never guess a site or an environment.
2. **Settle the data.** If `jde_data/` holds an export that fits, ask as "Same data or a new pull" in `SKILL.md` says, together with anything missing from step 1. Then take one export: the CSV and the `_guide.md` with the same name. For a new pull, or if there is no export, use the Request a pull playbook. Don't ask how many records to expect: an export is held only when it shows a sign of missing records.
3. **Settle the rules, once.** If will-bot says that the meaning of the columns and codes isn't confirmed, follow the Backlog rules playbook, then go on here. After that it doesn't ask again for the same pull, environment and site.
4. **Start the report** with the `assign_task` tool. Leave out `to`, name this playbook, give the CSV and its guide as sources, and fill in `report`. Call the file `work-order-backlog-<cutoff>.md`.
5. **If it is held,** give the user the reason in its own words and what is needed. Show no totals, not even partial ones. Don't try another export, calculate it yourself, or use the Build a report playbook instead. Once the export is right, start a new task. If the reason is a status or priority it doesn't know, propose the rules again with that code added, as the Backlog rules playbook says.
6. **When it is done, open the interactive page** as "Open the finished report" in `SKILL.md` says, with the path the result gives for the same page as a file. Link it too, exactly as the result gives it. The user can filter and sort it there, and export what they see to Excel. Never build your own page or spreadsheet for it.
7. **Answer follow-up questions from the text version of the finished report,** such as which overdue jobs are blocked. Don't open a newer export unless the user asks for a refresh.

**In the tracked task**

1. Read the report that is already in the file.
2. Under Follow-ups, put the lines in the order the planner should act on them.
3. Add a short note to a line only when a fact of that order makes the next step clearer.

**Check:** every order under Follow-ups is there once, and nothing outside that section changed.

**Reply:** the decision first, in one or two sentences, then the link to the interactive report, the pull time and the cutoff. For a held report, the reason and what is needed.
