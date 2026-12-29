# Check an unclear send

JDE may have created all, some or none of the rows. Sending again could create them twice.

1. **Don't send anything.** Say plainly that nobody knows yet which rows were created.
2. **Look for JDE's answer** in the batch's folder. If the file is there, read it: it may settle some rows.
3. **Ask the user to look in JDE** at the open work requests for that equipment. Give them a short list: equipment number, description and the time of the send, from the `_sent.txt` mark. Ask which rows are there, with their numbers.
4. **Write what they found** in `outcome.md` in the batch's folder, one line per row: created, not created or unknown.
5. **For rows that were not created,** write a new file with only those rows in a new folder, and go on with step 5 of the Create work requests playbook. Leave out any row that is still unknown.
6. **If it keeps happening,** suggest sending fewer rows at a time, and give the user the exact error for whoever runs the AIS Server.

**Check:** every row in the batch is marked, and no row that is created or unknown is in the new file.

**Reply:** first, what is known and unknown. Then what to look for in JDE. After the user answers, the state of each row and the next step.
