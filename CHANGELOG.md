# Changelog

What people see after will-bot updates itself. Write each line for them, not for developers.

## 0.18.0

- **Research Bot** now has its own research playbooks. For a bigger question it shows you a plan first, sends out up to three researchers at once, and has a separate checker go through the sources before you get the brief. Quick questions still get a quick answer. Start a new chat with it to use them.

## 0.17.0

- When the **Chief of Staff** passes your request on, the employee's questions and approvals now show in the Chief's chat. Answer them there, and the employee carries on. Results come back to the Chief's chat too.
- **Ready to use** on the dashboard has an X on each item, to take it off the list. The file stays where it is.

## 0.16.0

- **Dr Egg** now works in the background. He keeps checking the team every week, and shows up in the sidebar only when he has something to tell you. Find him any time under **Hidden** at the end of the list.
- You can do the same with anyone except the Chief of Staff: turn on **Hide from the sidebar** in their details panel.
- This note no longer shows stray asterisks.

## 0.15.0

- **AMS Marketing** saves every finished draft as a Google Doc. On your next request it asks once which Google Drive folder to use: a new one, or one you have. Connect Google Drive in Claude first.
- When you ask the Chief of Staff for a marketing draft, AMS Marketing now makes it in its own chat, because a tracked task can't reach Google Drive.

## 0.14.2

- **AMS Reporting** opens each finished report in your browser by itself. The link is still in the chat.
- It no longer says a report will be held without a row count because of something it noted before the last update.

## 0.14.1

- **AMS Reporting** no longer asks how many rows JDE has before it pulls data, also not for the work order backlog. It still warns you, and holds the backlog report, when JDE says more records exist or the export stops at exactly 100 rows.

## 0.14.0

- **AMS Reporting** can now make the work order backlog report from your real JD Edwards exports. The first time, it reads your own documentation, for example in Google Drive, and drafts what each column and status code means. You check the draft on a card and approve it once. Later reports for the same pull, environment and site use it without asking.
- will-bot tries the draft on a real export before you see it. The card shows how many orders each status covers and one order to compare with JD Edwards, and lists first whatever the documentation didn't say.
- JD Edwards reports you ask the **Chief of Staff** for now always go to AMS Reporting's own chat, where it can run the calculations. Before, one could get stuck in review.
- **AMS Reporting** and **AMS Work Requests** check for Python when you set them up, and tell you where to get it if it's missing.
- New in the marketplace: **Ask AMS** answers questions from one Google Drive folder and links the files it used. It can't open anything else. Connect your Google Drive and paste the folder's link in its details panel.
- **Talk** and **Dictate** no longer cut you off when you stop to think. They now wait until you have been quiet for five seconds. Talk then sends your message, and Dictate stops and leaves your words in the box.

## 0.13.3

- **AMS Marketing** now comes with a fact sheet of AMS's products, taken from amseam.com, so it asks you less and tags fewer claims `[CONFIRM]`.
- It reads the facts, the checker's rules and an example before it writes, so fewer drafts fail the check.
- The examples are placeholders. Attach a real email, post, blog or product sheet and say "use this as an example", and it follows yours instead.

## 0.13.2

- **AMS Marketing** now fixes its own drafts. When its checker finds a problem, it corrects it and checks again without asking you, then gives you the finished drafts.
- Only serious problems, such as a claim without a source or a missing section, can hold a draft back. Each piece of a kit passes by itself, so one weak piece no longer fails the rest.
- What only you can supply, such as a booth number, is tagged in the draft and listed once at the end.

## 0.13.1

- Installing will-bot now opens the Claude sign-in when an old login on the computer has reached its time limit. Before, it skipped the sign-in and employees couldn't answer.
- When an employee can't reach Claude because of the sign-in, the chat now gives you one line to paste that signs you in again. You don't need to install anything else.

## 0.13.0

- Long chats now start fresh on their own, because employees work less well the longer a chat gets. When one gets very long, the employee finishes its reply and writes itself a handoff: what you asked for, what is done and what is left. Your next message starts fresh from that, in the same chat.
- A line in the chat tells you when this happens. Click it to read the handoff. It is also saved in the employee's folder, so you can correct it before your next message.
- If you write while the handoff is being made, your message waits for it. **Stop** ends the wait.
- **AMS Work Requests** now needs only your CSV template and the JD Edwards connection to start. It no longer asks about the environment, permissions or how you use each field.

## 0.12.0

- New in the marketplace: **AMS Work Requests**. It asks you a few questions to make one JD Edwards work request, or turns an email or spreadsheet into several. You approve every row, then type your JD Edwards password in a terminal window to send them. Once JD Edwards may have received a file, it won't send that file again.
- AMS Work Requests is new, so set it up with a development server first. Create one work request, and compare it with what you approved before you use production.

## 0.11.0

- Your **Chief of Staff** now only hands out and manages work. It passes on your words and leaves how the work is done, and what kind of file you get, to the employee and its playbook. It asks you only the questions the employee has.
- When something is nobody's job, the Chief says so, and does it only if you ask.
- A decision now counts only for the version on your screen. If the draft changed in the meantime, nothing is decided and you see the new version first.
- A task that waits for you no longer makes a separate tracked item, so it leaves **Needs you** as soon as you decide. If an old item is still there for a task that is already finished, press **Dismiss** once.
- You can now **Retire** an employee, at the end of its details panel. Its chats, memory, tasks and files are kept, and you can restore it. **Delete permanently** is a separate step that first shows what goes and what stays.
- If you work for more than one client, you can give each its own data folder, and will-bot refuses records from another client's. The guide says how to set one up, and what it can't check.

## 0.10.1

- Your **Chief of Staff** now gives a request to the employee whose job it is right away, instead of looking into it first. Ask for a report, and AMS Reporting starts on it. The Chief tells you who has it.
- If that employee is paused, the Chief says so and asks what you want to do.
- When you ask for a report and there is already an export, **AMS Reporting** asks whether to use the same data or run a new pull.

## 0.10.0

- New **Dashboard** at the top of the sidebar. It shows what needs you, who you are waiting on, what is ready to use and what your team is doing. The number beside it counts only the decisions waiting for you.
- Review a draft, answer a question or approve an action without leaving the page. Before you approve, it says what will happen.
- If something changed after you opened it, your decision isn't applied and you see the new version first.
- **Draft reminder** writes a follow-up message for you to check. Nothing is sent until you send it.
- Your chats keep going while the Dashboard is open, and text you haven't sent stays where it was.

## 0.9.0

- AMS Reporting has a new **work order backlog** report. It shows which overdue jobs can be scheduled, what is holding up the others, and the hours left by crew.
- The report opens as an interactive page. Click a total, a crew or an age to filter it, search, and sort any column. The page is one file you can share, and it works offline.
- **Export to Excel** saves the orders you see. Follow-ups, totals and the source are on their own sheets.
- will-bot works out the numbers itself and checks the export first. If the export isn't complete, you get the reason instead of a report.
- For now this works only with a made-up practice export. Your own JD Edwards exports are held until their columns and codes are set up.

## 0.8.0

- Ask your Chief of Staff for a finished piece of writing and it becomes a tracked task. The right employee writes it, will-bot checks it, and a second employee reviews it before you get it.
- For this, hire the new **Reviewer** from the marketplace. It compares each draft with its sources and sends mistakes back to be fixed.
- **Tasks** in an employee's details shows every step, score and cost. There you can answer a question, send a draft back, accept it or cancel. Tasks carry on after a restart.
- When the same mistake keeps coming back, will-bot can write a fix for the playbook and test it. It asks before it uses your plan, and it never changes a playbook itself.
- You can save a finished task as a test, to see whether an employee's work gets better or worse.
- Routines now show how their last run went: finished, failed and why, or waiting for you.

## 0.7.0

- Chats are quieter. The steps an employee takes fold into one line, such as "3 steps". Click it to see them.
- Ordinary requests now run on Sonnet, which uses less of your plan. Hard ones still use a stronger model, and you can always pick one yourself.
- A playbook can choose its model by naming a row in your pstack table. The guide shows how.
- The line about which model was picked no longer shows in the chat.

## 0.6.0

- A red number on an employee's picture shows how many things need you. Answering a card clears it, and employees are reminded to close anything your reply settles.
- Drag employees up or down to put them in your own order.
- Point at your name in the bottom left to see your Claude account and plan.
- When an employee grills you, its questions come as cards you can click. They wait 4 hours for an answer.
- The Handbook and Plugins pages are hidden for now. Employees still follow your saved handbook and use their plugins.

## 0.5.0

- Start a new chat with any employee. Click the pencil at the top of the chat. It keeps its job, memory, files and routines.
- Your old chats are saved. Click the clock next to the pencil to open one and carry on where you left off.
- Employees can search all of your chats with them, so you can mention something from an old one.

## 0.4.2

- On Windows, when a routine's precheck runs out of time, everything it started now stops too. Before, some of it could keep running in the background.

## 0.4.1

- AMS Reporting builds reports from JD Edwards data, asks for your login in a terminal window it never sees into, and has a second checker recalculate the numbers. It needs Python 3.8 or later on your computer.

## 0.4.0

- Hire premade employees. Click + at the top of the sidebar to see who's available.
- AMS Marketing drafts emails, posts and event kits for AMS, and has a second reader check each one.
- Employees now hand unfinished work to each other with everything the next one needs.
- The job-search employees now follow playbooks, including any you already hired.
- Dr Egg is now HR. He checks on your team every Monday and writes only if something needs fixing. Or ask him how the team's doing.
- New employees now come only from the marketplace. Dr Egg no longer hires, and the "Can hire" setting is gone. Employees you already have stay.

## 0.3.1

- Talk reads replies more smoothly, without small gaps in the middle.

## 0.3.0

- Talk to an employee out loud. Click the sound wave button, speak, and hear the reply.
- Dictation now says what went wrong when it can't hear you, and works after you've typed something.

## 0.2.1

- Pin employees to the top of the list. Point at one and click the pin.

## 0.2.0

- will-bot now runs on Windows as well as Mac.

## 0.1.0

- First release.
