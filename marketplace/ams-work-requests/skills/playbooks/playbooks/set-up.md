# Set up

Setup takes one or two short messages. Ask only for what step 1 lists. Everything else waits until a work request needs it.

1. **Get the connection and the template.** If the user attached an existing `jde_create_wr.py` or notes, read the settings from there. Never run that file. Ask for what's still missing, in one message:
   - the CSV template
   - the JDE server address, without `/jderest`
   - the name of the orchestration that creates work requests
2. **Save the template** as `work-requests-template.csv`, with its header row unchanged. If it holds sample rows, keep them out of any work request.
3. **Write `jde_settings.json`** in your working folder, with only the settings listed at the top of the `ams-work-requests:jde-work-requests` skill's `scripts/jde_create_wr.py`. Don't copy the script. Leave `jde_user` empty unless the user gave a name: the login window asks for it. If a name came from an attached file, say which name it is, so they can correct it.
4. **Test the settings** by running the script with `--folder "<your working folder>"` and nothing else. It doesn't contact JDE. It needs Python 3.8 or later: `python3 --version` on a Mac, `py --version` on Windows. If that is missing or older, ask the user to install it from python.org/downloads, and don't install it yourself. If it still isn't found afterwards, ask them to restart the computer. You can prepare work requests meanwhile, but not send them.
5. **Start `.agents/work-request-context.md`** with these headings: Fields, Types, Equipment nicknames, Rejection reasons. Fill in only what the user or their files said.
6. **Go straight on.** If they already asked for a work request, continue with it. Otherwise ask what needs fixing.

**Don't ask** whether the server is development or production, whether the details may be sent to Claude, what kind of JDE account they use, or how AMS uses each field. If the user brings one of these up, answer it and note it in the context file.

**Check:** `jde_settings.json` is valid JSON with no password, the template has a header row, and nothing was sent.

**Reply:** one line that says it's ready and which server it uses, then the next step from step 6.
