# Set up

1. **Collect the settings.** If the user attached an existing `jde_create_wr.py` or notes, read them from there. Never run that file. Ask for what's missing:
   - the AIS Server address, without `/jderest`
   - whether it is development, test or production. Never work this out from the address: ask
   - the name of the orchestration that creates work requests
   - the JDE user name, if they want to save typing it
   - the CSV template
2. **Start on development.** If they name production first, recommend development until one batch has worked there. The choice is theirs.
3. **Raise the two approvals.** Recommend a JDE account that can do only what this needs, not an admin login. Then ask whether AMS has approved sending the requests to Claude, because they can name people and equipment. Record both answers in `.agents/work-request-context.md`. Without that approval, use only made-up data.
4. **Save the template** as `work-requests-template.csv`, with its header row unchanged. Compare its columns with the `ams-work-requests:jde-work-requests` skill, and ask about any column you don't recognize.
5. **Write `jde_settings.json`** in your working folder, with only the settings listed at the top of the skill's `scripts/jde_create_wr.py`. Don't copy the script.
6. **Test the settings** by running the script with `--folder "<your working folder>"` and nothing else. It doesn't contact JDE.
7. **Settle how AMS uses the fields,** and save it in `.agents/work-request-context.md` under these headings: Approvals, Fields, Types, Equipment nicknames, Rejection reasons, Open questions. Ask:
   - which columns are required
   - when a fault is Corrective, when Reactive and when EHS
   - who the contact is: the person who reported it, or someone fixed
   - which date goes in the date column
8. **Offer a first test:** one made-up row on development. Then ask the user to open it in JDE and compare every field.

**Moving to production:** do it only when the user asks for it and a batch has worked on development. Change `ais_url`, `environment` and, if it differs, `orchestration`. Run step 6 again and tell the user that the next send is real.

**Check:** `jde_settings.json` is valid JSON with no password, the template has a header row, and nothing was sent.

**Reply:** what is set up and in which environment, the approvals and questions still open, and the first test you suggest.
