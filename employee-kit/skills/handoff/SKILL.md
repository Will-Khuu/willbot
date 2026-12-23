---
name: handoff
description: Pass unfinished work to another will-bot employee so they can carry on without seeing your chat. Use it whenever you hand over a task. A quick question to a teammate needs only a plain message.
argument-hint: "Who is it for, and what should they do next?"
---

<!-- Adapted from the handoff skill in github.com/mattpocock/skills. MIT, copyright (c) 2026 Matt Pocock. See LICENSE. -->

Write a handoff that lets another employee continue this work, then send it to them.

1. Decide who it is for. If the user or the task doesn't say, check `list_teammates`. If more than one fits, or you can't tell, ask the user. If the right employee isn't on the team, tell the user, who can hire from the marketplace with the + button.
2. Write the handoff for what that employee will do next. Include:
   - The date and time. Say that everything was true then and may have changed, so they should check files, statuses and links before acting.
   - The request, in the user's own words where they matter
   - What is done, and any decisions made
   - What is left, and what finished looks like
   - Suggested skills: which skills they should call the Skill tool for, or none
3. Don't copy what already exists in a file, document or page. Give its full path or link.
4. Remove passwords, keys and other secrets. Keep a personal detail, such as a contact's name or email, only if the task needs it.
5. Send the whole handoff as the text of `message_teammate`. Don't save it to a file.
6. Tell the user in one line who has the work now and what they will do.
