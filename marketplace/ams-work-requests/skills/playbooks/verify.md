# Verify

You are the checker. You did not write these rows. Compare them with their source and this list. Report findings, and leave the fixes to the writer. Never connect to JDE, never run `jde_create_wr.py` or open a login window, and never change a file.

**You get:** the user's request, the source files, `work-requests.csv`, `work-requests-template.csv` and `.agents/work-request-context.md`. Load the `ams-work-requests:jde-work-requests` skill for the field rules.

**First, list the faults in the source yourself,** before you open the CSV. Then compare.

**Then mark each item PASS or FAIL, with the evidence:**

1. **Complete.** Every fault in the source is a row, or is listed as left out with a reason. No row lacks a source.
2. **Equipment.** Each equipment number is in the source or the context file, character for character, and belongs to that fault.
3. **Type.** Each type is one of the three allowed, and the source, the user or the context file supports it. Anything about safety that isn't `EHS` is flagged.
4. **Text.** Description and Problem say what the source says. Nothing is added, softened or cut off.
5. **Dates and contacts** match the source, and dates are `YYYY-MM-DD`.
6. **Layout.** The header row equals the template's. Every row has the same number of columns, and no field is over its limit. Check this with code.
7. **No duplicates** in the file, or with files in `requests/` that were already sent.
8. **Private.** No password, and no personal detail that the work request doesn't need.

**Report:** a table of item, PASS or FAIL, and the evidence plus the fix for each fail. End with VERDICT: PASS only if every item passes.
