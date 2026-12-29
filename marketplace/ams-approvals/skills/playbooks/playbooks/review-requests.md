---
role: judgment and prose
---

# Review requests

1. **Settle the time frame.** Turn "last week" into two dates and say them: "Monday 21 to Sunday 27 December 2026". Weeks run Monday to Sunday unless the context file says otherwise. If there is no time frame, ask on a card: the last 7 days, the last 30 days, or other dates. The dates are the days on which the requests were entered.
2. **Get the requests.** Say that a login window is about to open and that this first one only reads. Then run the script's `pull` with `--window`. Always pull again, unless the user is still working on a pull from today that has no `sent.txt`.
3. **Say what came back:** how many requests, and how many are waiting for approval. Pass on every WARNING. If `waiting_status` is empty, show the statuses with their counts, ask which one means waiting, save it in the settings and pull again. If nothing is waiting, say so and stop.
4. **Read every waiting request, and look for what the user should know:**
   - about safety: see "Safety first" in `SKILL.md`
   - the same equipment and a similar fault as another request in `pull.json`, also one that isn't waiting. Name its number and status
   - a missing equipment number, or a text that doesn't say what is wrong
   - how many days it has waited
5. **If more than 12 are waiting,** first give a short table of all of them, and ask whether to go through all of them or only some: safety, one site, or the oldest.
6. **Ask about each request, up to 4 on a card.** Safety first, then the oldest. The user can't see your files, so the question holds the whole request:

   ```
   Approve 123456 WR?

   Reactive, equipment *70412, Feed pump
   Description: Pump will not start
   Problem: Breaker trips on every start
   Requested by Pat Lee on 2026-12-28, site 30
   Note: 123401 is about the same pump and is already approved
   ```

   Show every field that has a value, also cost and priority. Leave out the Note line if there is nothing to note. The options are **Approve**, **Deny** and **Skip**, in that order, with one plain line each: "Skip: leave it waiting". They can type a question or a denial's reason under Other. Answer a question from the pull, then ask about that request again.
7. **Get a reason for each denial** that has none. Ask on a card, up to 4 at a time. Offer 2 or 3 short reasons that fit the facts, such as "Same fault as 123401" or "Not enough detail to act on". The user picks one or types their own.
8. **Write `decisions.json`** in the pull folder, as the `ams-approvals:jde-approvals` skill shows. Compare it with the user's answers, with code.
9. **Confirm the whole list.** This is the last stop before JDE changes.
   - **Up to 5 decisions: one card, with the list inside the question.** Options: Send, Change something, Don't send. Don't mark one as recommended.

     ```
     Send 2 decisions to <server>?

     APPROVE 123456 WR: Feed pump, pump will not start
     DENY 123457 WR: Conveyor 3, belt slips. Reason: Same fault as 123401
     Left waiting: 123458 WR
     ```

   - **More than 5: no card.** End your turn with a message that holds the counts, the server and a table of every decision with its reason, and asks the user to reply "send" or say what to change.
10. **Act on the answer.** Any change means a new `decisions.json` and a new confirmation. If everything was skipped, there is nothing to send: say so and stop.
11. **Send it.** Say that a second login window is about to open, and that they should check the list there and type the password only there. Closing it sends nothing. Then run the script's `send` with the pull folder and `--window`.
12. **Read the answer request by request.** If the script says decisions may have been saved, switch to the Check an unclear send playbook.
    - **Skipped:** someone else handled it since the pull. Say so. Don't send it again.
    - **Failed:** give JDE's reason word for word. If it is about permission, the user needs someone who may approve it. Never look for a way around it.

**If nothing was sent,** give the user the ERROR line and the likely cause: the VPN, the login, permission to run the orchestration, or the certificate (`ca_file`). Ask before you open another window. If no window can open, give the user the same command without `--window` to run in their own terminal.

**Check:** the user saw every request in full before deciding, every decision is theirs, the confirmed list equals `decisions.json`, and every decision has a result.

**Reply:** how many were approved, denied, skipped by JDE and failed. Then a table with each number, what it is about, the result and the reason. Last, which requests are still waiting because the user skipped them.
