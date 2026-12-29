# Set up

Setup takes one or two short messages. Ask only for what step 1 lists.

1. **Get the connection.** Take what the user already gave, or what is in a file they attached. Never run an attached script. Ask for what's still missing, in one message:
   - the JDE server address, without `/jderest`
   - the name of the orchestration that gets the requests
   - the name of the orchestration that approves or denies them
   - the status code that means waiting for approval. If they don't know it, go on: the first pull shows the codes in use
2. **Write `jde_settings.json`** in your working folder, with only the settings listed at the top of the `ams-approvals:jde-approvals` skill's `scripts/jde_approvals.py`. Don't copy the script. Leave `jde_user` empty unless the user gave a name. If a name came from an attached file, say which name it is, so they can correct it.
3. **Test the settings** by running the script with `--folder "<your working folder>"` and nothing else. It doesn't contact JDE.
4. **Start `.agents/approval-context.md`** with these headings: Statuses, Who may approve, Reasons. Fill in only what the user or their files said.
5. **Go straight on.** If they already gave a time frame, continue with the Review requests playbook. Otherwise ask which time frame they want to see.

**If an orchestration doesn't exist yet,** say that both are needed, save what you have in the context file, and stop. Never fill in a made-up name.

**Don't ask** whether the server is development or production, or whether the details may be sent to Claude. If the user brings one of these up, answer it and note it in the context file.

**Check:** `jde_settings.json` is valid JSON with no password, and nothing was sent.

**Reply:** one line that says it's ready and which server it uses, then the next step from step 5.
