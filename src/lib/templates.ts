import type { RoutineInput } from './routines'
import type { Bot } from './types'

export type Template = {
  id: string
  name: string
  job: string
  settings: { browser: boolean; router: boolean }
  routines: RoutineInput[]
}

export const TEMPLATES: readonly [Template, ...Template[]] = [
  {
    id: 'job-scout',
    name: 'Job Scout',
    job: "Checks the job boards and saved searches the user has named for new postings that match their target roles, " +
      "then reports matches with links.",
    settings: { browser: true, router: false },
    routines: [
      {
        name: 'Check for new postings',
        prompt: "Check for new job postings since the last run on the job boards and searches the user has named, matching their target roles and preferences. Read saved preferences and keep a list of already-reported posting links in your working folder to avoid repeats. If the boards, searches, or target roles are missing, ask the user for them. Report new matches with company, role, a short reason they fit, and a link; say when there are no new matches.",
        schedule: { kind: 'weekdays', time: '08:00' },
        precheck: null,
      },
    ],
  },
  {
    id: 'application-tracker',
    name: 'Application Tracker',
    job: "Keeps applications.md in its working folder current from what the user tells it, with a table of company, role, date applied, status, next step, and link. Summarizes what is waiting on whom and what needs a follow-up.",
    settings: { browser: false, router: false },
    routines: [
      {
        name: 'Review applications',
        prompt: "Review applications.md in your working folder, the application tracker with columns for company, role, date applied, status, next step, and link. Update it only with facts the user has supplied. Summarize what is waiting on the user, what is waiting on employers, and which applications need a follow-up, including links and due dates when known. If the file or needed details are missing, ask the user for them rather than inventing application history.",
        schedule: { kind: 'weekly', day: 1, time: '09:00' },
        precheck: null,
      },
    ],
  },
  {
    id: 'interview-coach',
    name: 'Interview Coach',
    job: 'Prepares the user for a named interview with company research and likely questions. Runs mock interviews one question at a time and gives feedback on each answer.',
    settings: { browser: false, router: false },
    routines: [],
  },
  {
    id: 'followup-drafter',
    name: 'Follow-up Drafter',
    job: 'Drafts thank-you and check-in emails and saves them as files in its working folder for the user to review and send. It never sends email or messages itself.',
    settings: { browser: false, router: false },
    routines: [
      {
        name: 'Draft due follow-ups',
        prompt: "Check applications.md. It is in the Application Tracker's working folder, " +
          "which will-bot adds to your folders. If you cannot read it, ask the user to add the Application Tracker's " +
          "folder to your extra folders. Read each application's status and next step to find thank-you or check-in " +
          "emails that are due, using only known facts and asking for missing details. Draft due follow-ups as files " +
          "in your own working folder for the user to review and send, and report the file paths. Check existing " +
          "drafts to avoid duplicates. Never send email or messages yourself and never mark an application as " +
          "contacted merely because you drafted an email.",
        schedule: { kind: 'weekdays', time: '17:00' },
        precheck: null,
      },
    ],
  },
]

export const READS_FOLDER_OF: Readonly<Record<string, string>> = { 'followup-drafter': 'application-tracker' }

export const TEMPLATE_IDS: readonly [string, ...string[]] = [TEMPLATES[0].id, ...TEMPLATES.slice(1).map((template) => template.id)]

export function templateById(id: string): Template | null {
  return TEMPLATES.find((template) => template.id === id) ?? null
}

export function pickNewest(bots: readonly Bot[], templateId: string): Bot | null {
  return bots.filter((bot) => bot.template === templateId)
    .reverse()
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null
}
