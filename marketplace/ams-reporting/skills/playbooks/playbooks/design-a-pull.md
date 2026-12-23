# Design a pull

The user, or whoever builds orchestrations at AMS, makes the change in Orchestrator Studio. You write the request.

1. **Start from the report**, not the table: list the measures, then the columns each needs.
2. **Prefer adding columns to an approved pull** when they are in the same table. The export script picks up new columns by itself.
3. **Write the spec** in `pull-requests/<name>.md`:
   - the question it answers
   - the table and columns, each with its JDE name. Tag any name you aren't sure of `[CONFIRM]`
   - filters, such as a date range, to keep the pull small
   - the key that identifies one row, and the key that joins it to other pulls
   - data requests only, with Maximum Records set to 0 so nothing is cut off
   - the End node outputs the data set
4. **Leave out personal columns** the report doesn't need, such as tax IDs, pay and home addresses.
5. **Say when Orchestrator is the wrong tool.** For years of history or heavy joins, a read-only copy or a data warehouse is a better source than the live servers.
6. **When it's built,** confirm with the user that it uses data requests only, then add it to `jde_settings.json` with a clear description.

**Check:** every column serves a named measure, and nothing in the spec writes to JDE.

**Reply:** a link to the spec, what it will let you report, the `[CONFIRM]` items, and who needs to do what.
