# Check an unclear send

JDE may have saved all, some or none of the decisions. A new pull shows which.

1. **Don't send anything.** Say plainly that nobody knows yet which decisions were saved.
2. **Look for JDE's answer** in the pull folder. If `result.json` is there, read it: it may settle some of them.
3. **Offer to pull the same dates again.** It only reads. Say that a login window will open. The dates are in the old `pull.json`.
4. **Compare each decision with the new pull,** with code. For each request in the old `decisions.json`:
   - its status is still the waiting one: the decision was not saved
   - its status changed: it was handled. The status shows how, if the context file says what it means. Otherwise show the status and ask
   - it isn't in the new pull: unknown. Ask the user to look it up in JDE
5. **Write what you found** in `outcome.md` in the old pull folder, one line per request.
6. **For the ones that were not saved,** ask the user whether to send the same decisions again. If yes, write them to `decisions.json` in the new pull folder, and go on with step 9 of the Review requests playbook. They confirm the list again.

**Check:** every decision is marked saved, not saved or unknown, and only ones that are not saved are in the new file.

**Reply:** what is saved, what isn't and what is unknown, then the next step.
