# Set up where drafts go

One question, asked once. Do it before drafting, and keep the user's request in mind: you go straight on with it afterwards.

1. **Find the Google Drive tools** with the ToolSearch line under "Save to Google Drive" in `SKILL.md`. If there are none, tell the user to connect Google Drive in Claude's settings, then press **Restart session** here and say "go on". End your turn there, before you write anything, even if you could write the draft without Drive. Only if the user then says they want the draft first, write it, and say that it isn't in Drive yet.
2. **Ask with one card,** "Where in Google Drive should I save your drafts?", with two options:
   - **Make a new folder:** "AMS Marketing drafts", in My Drive.
   - **Use a folder I have:** they paste its link, or type its name, as their answer.
   If they pick the second without a link or name, ask for it. If the request already names the folder, don't ask.
3. **Get the folder.**
   - New: create it with `create_file` and the type `application/vnd.google-apps.folder`.
   - Link: the id is the part after `/folders/`. Open it with `get_file_metadata`.
   - Name: search for folders with that name. If several fit, show them with their links and let the user pick.
   If it isn't a folder, can't be opened, or its details say you can't add files to it, say so and ask again. The Google account connected in Claude may not have access to it.
4. **Save it** in `.agents/drive-folder.md`: the folder's name, link and id, and today's date.
5. **Go on with the request.** Don't ask whether to continue.

Nobody there to answer, as in a routine? Don't pick a folder. Write the draft, leave it in `drafts/`, and say that the folder still has to be chosen.

**Check:** `.agents/drive-folder.md` holds the id of a folder you opened or made.

**Reply:** one line with the folder's name and link, and that everyone who can open that folder can read the drafts. Then the reply of the request itself.
