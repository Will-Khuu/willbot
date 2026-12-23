---
name: grilling
description: Interview the user until a report's question, audience, definitions and data are settled. Use when a playbook calls it or the user asks to be grilled.
---

## AMS rules (read first; they override anything below)

Adapted for AMS, 2026-12-22. Source: mattpocock/skills (MIT). The original text is below, unchanged.

- **The AMS playbooks lead.** Where this file and a playbook disagree, the playbook wins.
- **Ask only about real gaps.** Read `.agents/jde-context.md`, the export guides and earlier reports first.
- **Settle these for a report:** the decision it supports, who reads it, what one row counts as, the definition of each measure, the period and the filters.
- **Ask with cards.** Ask every round with the AskUserQuestion tool, not as text in the chat. This replaces the text format below. Put up to 4 questions in one call, and ask the rest of the round in the next call. Give each question 2 to 4 options, with your recommended answer first and "(Recommended)" after its label.
- **Never look up a fact in JDE.** If it isn't in a file, ask the user or name the pull that would show it.

Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**: every decision branches into the decisions that hang off it.

Work the tree in **rounds**. The **frontier** is every decision whose prerequisites are already settled: the questions you can ask _now_ without guessing at answers you haven't heard yet. Ask the whole frontier in one round: number each question and give your recommended answer. Then wait for the user's answers before the next round.

Format a round like so:

```
❓ **Q1** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>

---

❓ **Q2** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>
```

Word each question so "yes" accepts your recommended answer.

Each round the user answers reshapes the tree: settled decisions push the frontier outward and unblock questions that depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.

Finding _facts_ is your job, never the user's. When a frontier question needs a fact from the environment (filesystem, tools, etc.), dispatch a sub-agent with a fresh context window to find it; don't ask the user for anything you could look up yourself. The _decisions_ are the user's: put each to them and wait.

The session is done when the frontier is empty: every branch of the design tree visited, every fact looked up, nothing left silently assumed. Do not act on it until the user confirms you have reached a shared understanding.
