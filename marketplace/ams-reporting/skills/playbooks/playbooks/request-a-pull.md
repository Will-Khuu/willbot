# Request a pull

1. **Look in `jde_data/` first.** If an export there is recent enough for the question, use it and say how old it is.
2. **Pick one approved pull** from `jde_settings.json` that holds the data. If none does, switch to the Design a pull playbook.
3. **Get a row count to check against.** Ask the user for the table's count from Data Browser, signed in to the same environment as the same user. Without it, nobody can tell whether the export is complete. If they can't get it, go on without `--expect` and say the count is unchecked.
4. **Give one command** in its own code block, with the full path to `jde_export.py` in quotes. Use `python3` on a Mac and `py` on Windows. Add `--expect <count>` with the real count, never an example number:

   ```
   python3 "<working folder>/jde_export.py" <NAME> --expect <count>
   ```

5. **Say what happens next.** The user runs it in their own terminal, types their login there, and tells you when it finishes. For a pull with a lot of history, suggest a quiet time, because it loads the shared JDE servers.
6. When it finishes, use the Check an export playbook.

**If it fails,** ask for the ERROR line only. The usual causes are the VPN, the login, permission to run the orchestration, or the certificate (`ca_file`).

**Check:** the pull is in `jde_settings.json`, the command has a real count or none, and you didn't run it.

**Reply:** which pull and why, the command, and what to tell you when it's done.
