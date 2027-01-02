# Deep research

1. **Plan first.** Write a short plan: the question, 2 to 4 subquestions that don't overlap, the kinds of sources for each, and how many researchers (3 at most). State what you assume, such as the country or the period. Then ask for a yes with a question card. Offer changes to the question or its limits there, never to leave out the citation check. When nobody can answer, as in a routine, write down your assumptions and go on.
2. **Save the approved plan** as `research_notes/<topic>/plan.md` in your working folder. Note in it what is finished as you go. If the conversation was shortened or restarted, read it before you go on.
3. **Start the researchers, all in one message,** with the Agent tool: `subagent_type: "general-purpose"`, `model: "sonnet"`, `run_in_background: false`. Each gets one part and can't see this chat, so write in its prompt:
   - Its question, what is outside its part, and the limits the user set
   - The sources to look for first. Primary ones beat articles that quote them
   - How to search: short, broad searches first, then narrower ones based on what turns up. Open the pages, don't rely on snippets. Run searches in parallel
   - When to stop: the question is answered, nothing new turns up, or after about 15 searches and pages
   - Where to save its notes: the full path of `research_notes/<topic>/<part>.md`. Each finding in one line with its link and date, then what it inferred, where sources disagree, and what it couldn't find
   - To reply with a three-line summary and the path only, and never to invent a source
4. **Read the notes and look for gaps.** If something the answer depends on is missing, look it up yourself or send one more researcher, if fewer than 3 have run. Do this once, then write with what you have and name the gap.
5. **Draft the brief** as `<topic>-brief.md` in your working folder, as long or as short as the user asked:
   - The answer, in two or three sentences
   - The evidence, with a link right after each fact
   - What it means for the user, and what to do next. Show the numbers behind anything you worked out yourself
   - What is uncertain: inferred claims, sources that disagree, and what nobody could confirm
   - Sources, with dates
6. **Have a fresh checker go through the citations,** with the Agent tool: `subagent_type: "general-purpose"`, `model: "sonnet"`, `run_in_background: false`. Always do this; checking your own work doesn't replace it. Give it only the full paths of the brief and the notes folder. It opens the link behind every number and key claim and replies with a list: supported, not supported (with what the page really says), or couldn't open. It also redoes every calculation from the brief's own numbers. It doesn't change the brief.
7. **Fix the brief.** Correct or remove everything that isn't supported or doesn't add up. Keep a claim whose page couldn't be opened only if you label it as not confirmed.
8. **Reply** with the answer, the two or three findings that matter most, what is uncertain, and the full path of the brief. Add one line on the check: how many claims were checked, and what was changed.

**Check:** every number in the brief has a link, inferred claims are marked, and a separate checker went through the final claims.
