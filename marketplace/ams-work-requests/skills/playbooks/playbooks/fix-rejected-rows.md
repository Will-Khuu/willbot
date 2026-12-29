# Fix rejected rows

1. **Open JDE's answer** in the batch's folder, and match each rejected or skipped row to its row in the CSV by its text.
2. **Sort them by reason:**
   - **Duplicate of an open work request:** it already exists. Leave it out, unless the user says it is a different fault. Then ask what is different, and put that in the description. Never reword a row only to get past the check.
   - **A wrong or missing value:** ask the user for the right one. Don't try other values to see what JDE accepts.
   - **A reason you don't understand:** show it word for word, and suggest asking whoever built the orchestration.
3. **Write a new file with only the fixed rows,** in a new `requests/<date>-<topic>-fixed/` folder. Never put back a row that JDE created.
4. **Go on with step 5 of the Create work requests playbook.** The user approves these rows again.
5. **Save the lesson** in `.agents/work-request-context.md` if the reason shows a rule you didn't know.

**Check:** no row in the new file was created before.

**Reply:** each rejected row, why it was rejected and what happens to it now. After a new send, its result.
