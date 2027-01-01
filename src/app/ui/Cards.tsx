'use client'

import { useEffect, useState, type FormEvent } from 'react'
import type { Answers, ApprovalItem, QuestionItem } from '@/lib/types'
import { Icon } from './icons'

// The cards a decision is made on, in a chat and on the dashboard.

function outcomeOf(item: ApprovalItem): string {
  if (item.state === 'allowed') return 'Approved.'
  if (item.state === 'expired') return 'No answer in time, so it was not done.'
  if (item.state === 'denied') return item.plan ? 'Sent back to keep planning.' : 'Denied.'
  return ''
}

const OTHER = '__other__'

// Choices not sent yet, for a page that closes and reopens the card.
export type AnswerDraft = { picked: Record<string, string[]>; other: Record<string, string> }

type QuestionProps = {
  item: QuestionItem
  who: string
  onAnswer: (a: Answers) => Promise<void>
  busy?: boolean
  draft?: AnswerDraft
  onDraft?: (draft: AnswerDraft) => void
}

export function QuestionCard({ item, who, onAnswer, busy = false, draft, onDraft }: QuestionProps) {
  const [picked, setPicked] = useState<Record<string, string[]>>(draft?.picked ?? {})
  const [other, setOther] = useState<Record<string, string>>(draft?.other ?? {})
  // Only a change is news, not a new onDraft.
  useEffect(() => onDraft?.({ picked, other }), [picked, other])
  const answerOf = (q: QuestionItem['questions'][number]) =>
    (picked[q.question] ?? [])
      .map((label) => (label === OTHER ? (other[q.question] ?? '').trim() : label))
      .filter(Boolean)
      .join(', ')
  const complete = item.questions.every((q) => answerOf(q))
  const toggle = (question: string, label: string, multi: boolean) =>
    setPicked((cur) => {
      const now = cur[question] ?? []
      if (!multi) return { ...cur, [question]: [label] }
      return { ...cur, [question]: now.includes(label) ? now.filter((l) => l !== label) : [...now, label] }
    })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!complete || busy) return
    void onAnswer(Object.fromEntries(item.questions.map((q) => [q.question, answerOf(q)])))
  }

  return (
    <form className={`card approvalCard${item.state === 'pending' ? ' pending' : ''}`} onSubmit={submit}>
      <div className="cardHead attention">
        <Icon name="alert" size={16} strokeWidth={2.5} />
        <span>{who} has a question</span>
      </div>
      {item.questions.map((q, qi) => {
        const name = `${item.id}-${qi}`
        const type = q.multiSelect ? 'checkbox' : 'radio'
        const chosen = picked[q.question] ?? []
        return (
          <fieldset key={q.question} className="question" disabled={item.state !== 'pending' || busy}>
            <legend className="questionText">
              <span className="chip">{q.header}</span> {q.question}
            </legend>
            {q.options.map((o) => (
              <label key={o.label} className="option">
                <input
                  type={type}
                  name={name}
                  checked={chosen.includes(o.label) || item.answers?.[q.question]?.split(', ').includes(o.label) === true}
                  onChange={() => toggle(q.question, o.label, q.multiSelect)}
                />
                <span>
                  <span className="optionLabel">{o.label}</span>
                  {o.description && <span className="optionDescription">{o.description}</span>}
                </span>
              </label>
            ))}
            {item.state === 'pending' && (
              <label className="option">
                <input
                  type={type}
                  name={name}
                  checked={chosen.includes(OTHER)}
                  onChange={() => toggle(q.question, OTHER, q.multiSelect)}
                />
                <input
                  className="field"
                  placeholder="Other"
                  aria-label={`Other answer to: ${q.question}`}
                  value={other[q.question] ?? ''}
                  onFocus={() => !chosen.includes(OTHER) && toggle(q.question, OTHER, q.multiSelect)}
                  onChange={(e) => setOther((cur) => ({ ...cur, [q.question]: e.target.value }))}
                />
              </label>
            )}
            {item.state === 'answered' && item.answers && <div className="cardOutcome">Answered: {item.answers[q.question]}</div>}
          </fieldset>
        )
      })}
      {item.state === 'pending' ? (
        <div className="cardButtons">
          <button className="primaryButton" type="submit" disabled={!complete || busy}>
            Send answers
          </button>
        </div>
      ) : (
        item.state === 'expired' && <div className="cardOutcome">No answer in time.</div>
      )}
    </form>
  )
}

type ApprovalProps = {
  item: ApprovalItem
  who: string
  onDecide: (d: 'allow' | 'deny') => void
  busy?: boolean
  // Shows the input without a click.
  open?: boolean
}

export function ApprovalCard({ item, who, onDecide, busy = false, open = false }: ApprovalProps) {
  return (
    <div className={`card approvalCard${item.state === 'pending' ? ' pending' : ''}`}>
      <div className="cardHead attention">
        <Icon name="alert" size={16} strokeWidth={2.5} />
        <span>
          {who} {item.plan ? 'has a plan for you' : 'needs your approval'}
        </span>
      </div>
      <div className="approvalAction">{item.action}</div>
      {item.detail && <div className="approvalDetail">{item.detail}</div>}
      {item.body &&
        (item.plan || item.review ? (
          <pre className={item.review ? 'approvalBody reviewBody' : 'approvalBody'}>{item.body}</pre>
        ) : (
          <details className="approvalInput" open={open}>
            <summary>Input</summary>
            <pre className="approvalBody">{item.body}</pre>
          </details>
        ))}
      {item.state === 'pending' ? (
        <div className="cardButtons">
          <button className="primaryButton" disabled={busy} onClick={() => onDecide('allow')}>
            Approve
          </button>
          <button className="secondaryButton" disabled={busy} onClick={() => onDecide('deny')}>
            {item.plan ? 'Keep planning' : 'Deny'}
          </button>
        </div>
      ) : (
        <div className="cardOutcome">{outcomeOf(item)}</div>
      )}
    </div>
  )
}
