# Request a pull

1. **Look in `jde_data/` first.** If an export there fits and the user hasn't chosen yet, ask as "Same data or a new pull" in `SKILL.md` says.
2. **Pick one approved pull** from `jde_settings.json` that holds the data. If none does, switch to the Design a pull playbook.
3. **Tell the user a login window is about to open:** which pull, why, and that they type their JDE password only there. If they asked for the data or the report, or chose a new pull, that is their go-ahead. If you thought of the pull yourself, ask first. For a pull with a lot of history, suggest a quiet time, because it loads the shared JDE servers.
4. **Start the pull** with the original script in the `ams-reporting:jde-data` skill. Use `python3` on a Mac and `py` on Windows. Never ask the user how many rows to expect. If they give you JDE's count themselves, add `--expect <count>`:

   ```
   python3 "<jde-data skill folder>/scripts/jde_export.py" --folder "<your working folder>" <NAME> --window
   ```

   Run it in the background. It waits up to 15 minutes for the user, then prints the saved file or an ERROR line. It never shows you the login.
5. **When it finishes,** go straight on with the Check an export playbook.

**If Python isn't found,** do step 1 of the Set up playbook. Nothing was pulled, and no window opened.

**If it fails,** tell the user the ERROR line and the likely cause: the VPN, the login, permission to run the orchestration, or the certificate (`ca_file`). Ask before you open another window, because repeated wrong passwords can lock a JDE account. If no window can open, give the user the same command without `--window` to run in their own terminal.

**Check:** the pull is in `jde_settings.json`, you ran the original script, and only one window was opened.

**Reply:** while it waits, which pull it is and that the window is open. When it's done, what the export holds, or the error and what to try.
