---
role: judgment and prose
---

# Refresh and compare

1. **Find the earlier report** and its `calculate.py`, or the two exports to compare.
2. **Get the newer export.** If there isn't one, use the Request a pull playbook.
3. **Check that the two are comparable:** same pull, environment, columns and completeness. If not, say what differs before you compare anything. An incomplete export can make records look deleted.
4. **Run the same calculation on both.** Keep the definitions the same. If one has to change, recalculate the old data with the new definition too.
5. **Compare record by record** where there is a key: added, removed and changed, with a count of each. Say "no longer in the export," not "deleted," because row security or a filter can hide a record.
6. **Save it as a new report** in its own folder, with steps 5 to 8 of the Build a report playbook. Leave the old report as it is.

**Check:** old rows, plus added, minus removed, equals new rows, and both pull times are in the report.

**Reply:** a link to the report, what changed in two sentences, both pull times, anything that makes the comparison unsafe, and the checker's verdict.
