// What the stand-in for Claude does with each tracked task, by the file it makes.
// drafts: one text per draft. claims: [words in the draft, source, words in the source].
// questions: it asks these first. help: another employee's part. hold: it never finishes.

const INVITATION = (opening) => `# Subject

Your places at the customer day

# Email

Hello Dana,

${opening}

The customer day is at the North Mill training room, and doors open at 9 in the morning. Larkspur Paper can bring up to six people.

Please reply with the names of the people who are coming.

Thank you
`

const EVENT_CLAIMS = [
  ['doors open at 9 in the morning', 'customer-day-notes.md', 'Doors open at 9 in the morning'],
  ['Larkspur Paper can bring up to six people', 'customer-day-notes.md', 'Larkspur Paper can bring up to six people'],
]

export const TASKS = {
  'larkspur-invitation.md': {
    drafts: [
      INVITATION('We would be delighted to welcome you to an exciting day of learning, networking and inspiration with our whole team.'),
      INVITATION('You asked how other mills plan a week of work around parts that have not arrived. Two planners will show how they do it.'),
    ],
    claims: [...EVENT_CLAIMS, ['Two planners will show how they do it', 'customer-day-notes.md', 'Two planners show how they plan a week around late parts']],
    summary: 'The invitation is ready to read.',
  },
  'customer-day-post.md': {
    drafts: ['Parts arrive late, and the week still has to be planned.\n\nAt our customer day, two planners show how they do it. Ask us for a place.\n'],
    claims: [['two planners show how they do it', 'customer-day-notes.md', 'Two planners show how they plan a week around late parts']],
  },
  'training-room-handout.md': {
    drafts: ['# Your morning at North Mill\n\nDoors open at 9 in the morning. Start at the front desk and pick up a badge.\n\nBring one planning question from your own site.\n'],
    claims: [['Doors open at 9 in the morning', 'customer-day-notes.md', 'Doors open at 9 in the morning']],
  },
  'customer-day-pack.md': {
    help: {
      to: 'ams-reporting', goal: 'Write a one-page summary of what customers asked about', deliverable: 'customer-questions-summary.md',
      details: 'It goes at the front of the customer day pack. Use only the notes.',
    },
  },
  'customer-questions-summary.md': { hold: true },
  'supplier-letter.md': { questions: ['Which supplier is the letter for?'] },
  'room-booking-note.md': { questions: ['Which room should the note name?'] },
  'holiday-cover-note.md': { questions: ['Who covers the planning desk that week?'] },
}
