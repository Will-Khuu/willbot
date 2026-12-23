# Employee marketplace

Date: 2026-12-22. Status: waiting for William's review.

## Goal

A will-bot user clicks **+**, browses premade employees and hires one. Each employee's playbooks and tools come as a Claude Code plugin that only that employee loads.

Decisions already made:

- Only William publishes.
- The catalog lives in the main will-bot repo. The repo is public, so everything in the catalog is public.
- Hiring moves to the marketplace. Dr Egg becomes HR in a separate, later piece of work and keeps his hire tool until then.

## The catalog

Each employee is one folder. The folder name is its permanent id.

```
marketplace/
  job-scout/
    employee.json
    avatar.png                     optional
    .claude-plugin/plugin.json
    .mcp.json                      optional, for tools it needs
    skills/playbooks/SKILL.md
    skills/playbooks/playbooks/*.md
```

`employee.json`:

| Field | Meaning |
| --- | --- |
| `name` | Default display name, under the existing name rules |
| `category` | One of a fixed list, used for the gallery filter |
| `summary` | One line for the gallery card |
| `job` | The job in the employee's prompt, up to 500 characters |
| `welcome` | The first chat message, which asks for what the employee needs |
| `settings` | `browser`, `model` and `router` |
| `connectors` | Accounts it uses. Each has a name, a reason and whether it is required |
| `routines` | Same shape as today's routine input, including prechecks |
| `readsFolderOf` | Optional id of another employee whose folder it reads |
| `listed` | `false` hides it from the gallery |

A new `src/lib/marketplace.ts` reads and validates the catalog. It replaces `src/lib/templates.ts`, and the four job-search templates become catalog folders with the same ids.

will-bot runs from its release folder, so the catalog is at `marketplace/` under the server's working folder. As in `dataDir.ts`, paths are joined as plain strings to keep the folder out of Turbopack's build.

## Hiring

The employee's existing `template` field stores the catalog id. No data migration is needed, and employees already hired from a job-search template gain its plugin automatically.

1. The gallery calls `POST /api/marketplace/<id>/hire`.
2. The server checks that the entry is listed, that nobody on the team already has this id, and that the team has fewer than 20 employees.
3. It creates the employee, links folders for `readsFolderOf`, adds the routines switched off and saves the welcome message to its chat.
4. If a step fails, it removes the new employee and undoes any folder link, then returns the reason. The user never gets a half-made employee.
5. The app opens the new employee's chat.

The user confirms on the employee's page, which shows its job, settings, accounts and routines, including any precheck command. There is no second approval card.

The hire steps move out of `agent.ts` into `src/lib/hire.ts`, shared by the route and Dr Egg's tool.

The welcome message is fixed text, so hiring uses none of the user's Claude plan. It is also added to the employee's prompt, so a short reply such as "yes" makes sense to it.

## Loading the plugin

When a session opens for an employee with a catalog id, will-bot adds two session options:

- `plugins: [{ type: 'local', path: <catalog folder> }]`
- an allow rule, `Read(/<absolute catalog folder>/**)`

Nothing is installed on the user's computer, and no other employee gets the plugin.

A throwaway plugin tested on 2026-12-22 on a Mac with the installed SDK showed:

- The skill appears as `<plugin>:playbooks`, only in the session given the plugin.
- Without the allow rule, opening a playbook asks for permission, because the file is outside the employee's folder.
- With the rule, the playbook opens without asking.

The Windows form of the rule is untested and must be checked on a Windows computer before release.

Catalog plugins may contain skills and MCP servers, but not hooks, because hooks run commands without the user seeing them.

## Messaging and handoffs

Every employee, from the marketplace or not, can message and hand work to any other with `list_teammates` and `message_teammate`, as today. The current limits stay: a chain stops after 6 messages in a row, and a paused employee, or one working for the Chief, can't be messaged.

- The recipient works in its own session, so it has its own plugin and playbooks.
- It doesn't see the sender's chat, so a handoff message includes the request, what is done, what is left and the paths of any files.
- A catalog playbook may name another catalog employee to hand off to. If that employee isn't on the team, the sender tells the user, who can hire it from the marketplace.

### The handoff skill

Every employee gets a `handoff` skill, adapted from [mattpocock/skills](https://github.com/mattpocock/skills/blob/4536c43243015826ff5a107fa6379f3f2419ae6c/skills/productivity/handoff/SKILL.md) (MIT, copyright 2026 Matt Pocock). It ships in a small plugin inside will-bot, `employee-kit/`, which every session loads the same way as a catalog plugin. That covers existing, custom, starter and marketplace employees, including the Chief, and updates with will-bot. The license text ships beside it.

Kept from the original: the date and time with a warning to check anything that may have changed, suggested skills, links to existing files instead of copies, and tailoring to what the recipient will do.

Changed for will-bot:

| Original | will-bot version | Why |
| --- | --- | --- |
| Only a person can start it | Employees can use it themselves | They hand off work without being told to |
| Saved in the computer's temporary folder | Sent as the text of `message_teammate` | The recipient would need permission to open the file, and temporary files get deleted |
| Removes all personal information | Removes passwords, keys and other secrets, and keeps only the personal details the task needs | A recruiter's name or email may be the point of the handoff |

The prompt tells employees to use it when passing on unfinished work. A quick question to a teammate stays a plain message. If the user runs it without naming a teammate, the employee asks who it is for.

## Work from the Chief

Work the Chief delegates with the Agent tool runs inside the Chief's session, where the teammate's plugin is not loaded. Employees with a catalog plugin are therefore left out of the Chief's Agent team. His prompt lists them separately and tells him to use `message_teammate`.

The visible change is that their answers reach the Chief as a later message, not within the same turn.

## Playbook tests and corrections

Tests, corrections and playbook lists look only in the employee's own folder today. `skill.ts` will return the plugin's playbooks folder for a catalog employee and the current folder for everyone else.

- Test sessions load the plugin with the same options as a chat.
- Detecting an opened playbook must match the plugin's path too.
- The version shown with a test run is the will-bot version, since a release folder has no git history.
- Users can't edit catalog playbooks. When they correct a catalog employee, it logs the correction as today and also saves lasting preferences to its memory, so the correction takes effect.
- Corrections stay on the user's computer. Sending them to William is out of scope.
- `learning.ts` calls every user "William" and "he". It will say "the user" and "they".

## The gallery

**+** returns to the top of the sidebar and opens a full-page view like Plugins and Handbook. The old name-and-job form and `SHOW_NEW_EMPLOYEE` are removed.

- **Grid:** picture, name, summary and category, with search and a category filter. An employee already on the team shows **Hired**.
- **Employee page:** job, accounts, routines, settings and a **Hire** button. For someone already hired, the button is **Open chat**.
- **Accounts:** each shows Connected, Needs sign-in or Not set up, from the same check as the Plugins view. A missing account is a warning and does not block hiring.
- **Pictures:** `avatar.png` is used in the gallery, sidebar and chat. Without one, the current initials are used.
- **Full team:** Hire is disabled, with a note to remove someone first.

## Publishing and updates

William adds or edits a folder, merges it, raises the version, adds changelog notes and runs `npm run release`. Installed will-bots check for a release every hour and restart on it.

| After an update | Result for existing hires |
| --- | --- |
| Playbooks, skills and MCP servers | Updated |
| Name, job, settings and routines | Kept as the user has them |
| Chats, memory and files | Untouched |

To retire an employee, set `listed` to `false` and keep the folder, so existing hires keep their playbooks. If a folder is missing anyway, the employee still runs without its plugin and its details panel says so.

## Checks before release

`npm test` already runs before each release. It will fail when a catalog entry:

- has a missing or invalid `employee.json`, `plugin.json` or `SKILL.md`
- has a `readsFolderOf` or a playbook link that points to nothing
- contains hooks
- contains an email address or a home folder path

The last check catches slips. William still reviews each entry for private information.

## Testing

- **Unit:** catalog validation, hire rules, undo after a failed hire, playbook lookup for both kinds of employee, and the Chief's two team lists.
- **Handoffs:** marketplace to marketplace, marketplace to custom, custom to marketplace, and a handoff to someone not on the team.
- **Handoff skill:** it loads for existing, custom, starter and marketplace employees, an employee uses it unprompted for unfinished work, and no permission card appears.
- **In the app, on a Mac:** hire from the gallery, reply to the welcome, see a playbook open without a prompt, run a saved test, and have the Chief pass on work.
- **Existing data:** an employee hired earlier from a job-search template keeps its chat and gains its playbooks.
- **On Windows:** the plugin loads and playbooks open without a prompt.

## First version

The four job-search employees: Job Scout, Application Tracker, Interview Coach and Follow-up Drafter. They have no playbooks today, so William and Claude draft a `SKILL.md` and at least one playbook for each.

Two of William's own employees could follow, each reviewed by him before it goes into the public repo:

- **Steve Jobs**, with personal details removed and a different name.
- **Research Bot**. Every new install already starts with one, so we first decide whether that one should use the catalog version.

## Out of scope

- Publishing by anyone else, accounts, ratings and payments
- A private catalog
- Dr Egg as HR, which gets its own spec
- Changing a catalog employee's playbooks from inside will-bot

## Docs to update

The guide's starter employees and starter packs sections, the README's hiring lines, and "Adding a new agent" in `docs/company-rollout.md`, which says users can't add employees.
