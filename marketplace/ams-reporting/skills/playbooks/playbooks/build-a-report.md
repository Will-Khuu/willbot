---
role: judgment and prose
---

# Build a report

1. **Settle the brief** with the `ams-reporting:grilling` skill: the decision it supports, who reads it, each measure's definition, the period and the filters.
2. **Settle the data and test the brief against it.** If an export already holds the data, ask as "Same data or a new pull" in `SKILL.md` says. List the columns each measure needs and the export that has them. If something is missing, say so now and use the Request a pull or Design a pull playbook. Don't swap in a different measure without asking.
3. **Check the export** with the Check an export playbook, unless that export was already checked.
4. **Write `calculate.py`** in `reports/<date>-<topic>/`. It takes the export's path as an argument, uses only Python's standard library, and writes `results.json` beside itself. Count the rows before and after each filter and join.
5. **Write `report.html`** from `results.json`, as one file that needs no internet:
   - the answer in the first two sentences
   - any completeness warning, right under the answer
   - the headline numbers, then the tables, with a chart only where it shows something a table doesn't
   - definitions, rows left out and why, and what the data can't show
   - the pull name, pull time, environment and row count
6. **Escape text that comes from the data** before it goes into the HTML, so a value can't run as code.
7. **Verify** with a fresh checker and `verify.md`.
8. **Save agreed definitions** in `.agents/jde-context.md`, so the next report uses the same ones.
9. **Open the report** as "Open the finished report" in `SKILL.md` says.

**Check:** every number in `report.html` is in `results.json`, and the report opens with no internet connection.

**Reply:** a link to the report, the answer in two sentences, the pull time and completeness, the open `[CONFIRM]` items, and the checker's verdict.
