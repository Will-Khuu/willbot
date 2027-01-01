# Set up

1. **Check for Python.** Run `python3 --version` on a Mac or `py --version` on Windows. It must be 3.8 or later. If it is missing or older, ask the user to install it from python.org/downloads, tell them it's needed for the exports and the reports, and carry on with the settings meanwhile. Don't install it yourself. Check again before step 6. If it still isn't found after they installed it, ask them to restart the computer.
2. **Collect the settings.** If the user attached an existing `jde_export.py` or handoff notes, read the AIS address, user name, certificate path and approved orchestrations from them. Never run that file. Ask for what's missing:
   - the AIS Server address, without `/jderest`
   - whether it is development or production
   - each orchestration name, with what it returns and from which table
3. **Confirm each orchestration is safe.** Ask the user to check in Orchestrator Studio that it, and any orchestration inside it, uses data requests only. Form requests, connectors and custom scripts can write to JDE.
4. **Raise the two approvals.** Recommend an inquiry-only JDE account, not an admin login. Then ask whether the rows could describe real people, suppliers or prices, and if so, whether AMS has approved sending them to Claude. Ask this for development too, because it is often a copy of production. Record both answers in `.agents/jde-context.md`. Without that approval, use only made-up or non-sensitive data.
5. **Write `jde_settings.json`** in your working folder, with only the settings listed at the top of the `ams-reporting:jde-data` skill's `scripts/jde_export.py`. Don't copy the script.
6. **Test the settings** by running the script with `--folder "<your working folder>"` and nothing else. It lists the approved pulls and doesn't contact JDE.
7. **Start `.agents/jde-context.md`** if it doesn't exist, with these headings: Approvals, Pulls, Columns, Definitions, Expected counts, Open questions. Fill in only what the user confirmed.
8. **Explain the login window:** for each pull, a terminal window opens and the user types their JDE password there, never in chat. Offer the first pull, with the Request a pull playbook.
9. **If the user wants the work order backlog,** follow the Backlog rules playbook once the first export of work orders is there. It is part of setting up, so later reports don't ask about it.

**Check:** Python runs, `jde_settings.json` is valid JSON with no password and only names the user approved, and you started no pull the user didn't ask for.

**Reply:** what is set up, whether Python is ready, the approvals still open, and the first pull you suggest.
