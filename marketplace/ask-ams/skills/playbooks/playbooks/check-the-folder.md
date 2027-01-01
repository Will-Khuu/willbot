# Check the folder

1. **No folder set?** Tell the user to open your details panel, paste the folder's link under **Drive folder** and save. Stop here. A link pasted in this chat doesn't set it.
2. **No Google Drive tools?** Tell the user to connect Google Drive in Claude's settings, then press **Restart session**. Stop here.
3. **Get the folder's name** with `get_file_metadata` and the folder's id.
4. **Search with no query** to see whether files come back.

**If the folder can't be opened:** the Google account connected in Claude probably has no access to it. Tell the user to open the link in their browser with that account, and to ask the folder's owner for access.

**Reply:** the folder's name with a link to it, a few of the files you can see, and the question whether it is the right folder. If it is empty, say so.
