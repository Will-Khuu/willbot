---
role: judgment and prose
---

# Create work requests

1. **Read the whole source** and list every fault in it. Look up nicknames such as "the big compressor" in `.agents/work-request-context.md`.
2. **Find the gaps.** Each row needs the equipment number, the type, a description, and whatever else the template and the context file require. Ask for everything missing in one go, with the likely answer first. Never fill a gap with a guess.
3. **Look for repeats:** the same fault twice in the source, or in an earlier file in `requests/`. Ask whether it is a new fault.
4. **Write the file** at `requests/<date>-<topic>/work-requests.csv` with code, from the template's header row. Keep a copy of the source beside it. If that folder exists, use a new one.
5. **Check the layout with code:** the header equals the template's, each row has every column, no field is over its limit, and types and dates have the right form.
6. **Verify** with a fresh checker and `verify.md` when the rows came from a file or an email, or when there are more than 3. Fix every fail and check again, up to 3 rounds. If it still fails, show the user what is wrong and don't send.
7. **Ask for approval with the rows in front of the user.** They don't see your file or your tool calls, so an approval without the rows doesn't count.
   - **Up to 5 rows: one card, with the rows inside the question.** Options: Send, Change something, Don't send. Don't mark one as recommended. Write the question like this, with every column that has a value:

     ```
     Create 1 work request in DEVELOPMENT on <server>?

     1. Reactive, equipment *70412
     Description: Feed pump will not start
     Problem: Breaker trips on every start
     Date: 2026-12-28
     Contact: none
     ```

   - **More than 5 rows: no card.** End your turn with a message that holds the number of rows, the server, the environment and a table of every row, and asks the user to reply "send" or say what to change. Over 20 rows, also link the file.
   - Either way, name the texts you shortened and the faults you left out.
8. **Act on the answer.** Any change means a new file, then back to step 5, and a new approval.
9. **Say that a login window is about to open,** and that they should check the rows there and type the JDE password only there. Closing the window sends nothing.
10. **Send it** with the original script in the `ams-work-requests:jde-work-requests` skill. Use `python3` on a Mac and `py` on Windows:

    ```
    python3 "<jde-work-requests skill folder>/scripts/jde_create_wr.py" --folder "<your working folder>" "<path to work-requests.csv>" --window
    ```

    Run it in the background. It waits up to 15 minutes for the user, then prints JDE's answer or an ERROR line. It never shows you the login.
11. **Read the answer row by row.** Compare the number of results with the number of rows you sent. If they differ, or the script says work requests may have been created, switch to the Check an unclear send playbook. If rows were rejected, offer the Fix rejected rows playbook.

**If nothing was sent,** give the user the ERROR line and the likely cause: the VPN, the login, permission to run the orchestration, or the certificate (`ca_file`). Ask before you open another window. If no window can open, give the user the same command without `--window` to run in their own terminal.

**Check:** the approval card or message held every row, they match the file exactly, one window was opened, and every row has a result.

**Reply:** how many were created, skipped and rejected, and in which environment. Then a table of each row with JDE's status and reason, the work request number if JDE gave one, and what you need for the rejected rows.
