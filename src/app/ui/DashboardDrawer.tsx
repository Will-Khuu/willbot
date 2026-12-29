'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Decision, DecisionKind } from '@/lib/dashboard'
import {
  approveWords, cancelWords, changesOf, dueWords, exceptionsOf, failureWords, helpWords, isBlockedReport, isCut, offersOf, permitWords, safeLink, staleWords, versionOf,
  type RunView,
} from '@/lib/decide'
import { isOver, REASON_WORDS, type HumanDecision, type RunStatus, type Step, type Verdict } from '@/lib/runs'
import type { Answers, ApprovalItem, BotView, QuestionItem } from '@/lib/types'
import { askOf, endWords, helpOf, latestArtifact, openIn, openQuestions } from '@/lib/workflow'
import { api } from './api'
import { Avatar } from './Avatar'
import { ApprovalCard, QuestionCard, type AnswerDraft } from './Cards'
import { Icon } from './icons'
import { Markdown } from './Markdown'

export type DrawerTarget = { kind: 'decision'; decision: Decision } | { kind: 'task'; runId: string; title: string }

export type DrawerProps = {
  target: DrawerTarget
  // The decision is no longer in the queue: it was made here or somewhere else.
  gone: boolean
  bots: BotView[]
  now: number
  onClose: () => void
  // Reads the dashboard again after a change.
  onChanged: () => Promise<void>
  onOpenChat: (botId: string) => void
}

const KIND_WORDS: Record<DecisionKind, string> = {
  approval: 'Permission', plan: 'Plan', question: 'Question', draft: 'Approval', answers: 'Question', blocked: 'Blocked', item: 'To do',
}
const STATUS_WORDS: Record<RunStatus, string> = {
  queued: 'Waiting to start', running: 'Working', waiting_child: 'Waiting for another employee', waiting_human: 'Needs you', succeeded: 'Done', failed: 'Failed', cancelled: 'Cancelled',
}
const NODE_WORDS: Record<Step['node'], string> = { draft: 'Draft', check: 'Checks', review: 'Review', child: 'Help', combine: 'Joined file', human: 'Your decision' }
const GONE = 'This was already handled, here or elsewhere, for example from your phone.'
const NEWER = 'This task changed after you opened it. Look at what is here now, then decide.'

// What was typed but not sent, so closing the drawer loses nothing. Kept until the page is reloaded.
const notes = new Map<string, string>()
const answerDrafts = new Map<string, AnswerDraft>()

const FOCUSABLE = 'a[href], button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]'

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
const whenOf = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const nameIn = (bots: readonly BotView[], id: string) => bots.find((b) => b.id === id)?.name ?? 'A deleted employee'

export function DashboardDrawer(props: DrawerProps) {
  const { target } = props
  const id = target.kind === 'decision' ? target.decision.key : `run:${target.runId}`
  return <Drawer key={id} id={id} {...props} />
}

type BodyProps = Omit<DrawerProps, 'target'> & { id: string }

function Drawer({ target, ...props }: BodyProps & { target: DrawerTarget }) {
  const { onClose, now } = props
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const opener = document.activeElement
    panel.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        // Menus and the composer behind the drawer listen for it too.
        e.stopPropagation()
        close.current()
      }
      if (e.key === 'Tab') keepInside(e, panel.current)
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])

  const decision = target.kind === 'decision' ? target.decision : null
  const due = decision && dueWords(decision.due, new Date(now))
  return (
    <div className="drawerLayer">
      <div className="drawerShade" onClick={onClose} />
      <div className="drawer" ref={panel} role="dialog" aria-modal="true" aria-labelledby="drawer-title" tabIndex={-1}>
        <header className="paneHead drawerHead">
          <button className="drawerBack" onClick={onClose}>
            <Icon name="chevronLeft" size={18} />
            Dashboard
          </button>
        </header>
        <div className="drawerTitle">
          <p className="drawerKind">
            {decision ? KIND_WORDS[decision.kind] : 'Task'}
            {due && <span className={due.overdue ? 'overdue' : undefined}> · {due.text}</span>}
          </p>
          <h2 id="drawer-title">{decision?.title ?? (target.kind === 'task' && target.title)}</h2>
        </div>
        {target.kind === 'task' ? <RunBody {...props} runId={target.runId} title={target.title} chatId={null} since={null} />
          : target.decision.kind === 'item' ? <ItemBody {...props} decision={target.decision} />
            : target.decision.key.startsWith('card:') ? <CardBody {...props} decision={target.decision} />
              : <RunBody {...props} runId={target.decision.id} title={target.decision.title} chatId={target.decision.chatId} since={target.decision.since} />}
      </div>
    </div>
  )
}

// aria-modal says the page behind is out of reach, so Tab has to stay in here.
function keepInside(e: KeyboardEvent, panel: HTMLElement | null): void {
  const all = [...(panel?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((el) => el.getClientRects().length > 0)
  const [first, last] = [all[0], all.at(-1)]
  if (!panel || !first || !last) return
  const at = document.activeElement
  const outside = !at || !panel.contains(at)
  if (e.shiftKey ? outside || at === first || at === panel : outside || at === last) {
    e.preventDefault()
    ;(e.shiftKey ? last : first).focus()
  }
}

// Sends one decision at a time. send returns false when it was not sent after all.
function useAct({ onChanged, onClose }: Pick<DrawerProps, 'onChanged' | 'onClose'>) {
  const acting = useRef(false)
  const mounted = useRef(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => void (mounted.current = false)
  }, [])

  const act = async (send: () => Promise<boolean>, onFail?: () => void) => {
    if (acting.current) return
    acting.current = true
    setBusy(true)
    setError(null)
    try {
      if (await send()) {
        // It was sent. A failed refresh is the dashboard's to report.
        await onChanged().catch(() => {})
        // The user may have closed this one and opened another by now.
        if (mounted.current) onClose()
        return
      }
    } catch (cause) {
      setError(messageOf(cause))
      onFail?.()
    }
    // What the dashboard shows may be just as old.
    void onChanged().catch(() => {})
    acting.current = false
    setBusy(false)
  }
  return { act, acting, busy, error, setError }
}

// Reads the record behind a decision: on open, when the window gets focus again,
// when the decision leaves the queue, and when it was asked anew (since). onReplace
// hears about every later read.
function useRecord<T>(read: () => Promise<T>, gone: boolean, since: string | null, acting: { current: boolean }, onReplace?: (seen: T, fresh: T) => void) {
  const [data, setData] = useState<T | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const shown = useRef<T | null>(null)
  const turn = useRef(0)
  const put = (fresh: T) => {
    turn.current++
    shown.current = fresh
    setData(fresh)
    setFailed(null)
  }
  const load = async () => {
    const mine = ++turn.current
    try {
      const fresh = await read()
      if (mine !== turn.current) return
      if (shown.current !== null) onReplace?.(shown.current, fresh)
      put(fresh)
    } catch (cause) {
      if (mine === turn.current) setFailed(messageOf(cause))
    }
  }
  const latest = useRef(load)
  latest.current = load

  useEffect(() => {
    if (!acting.current) void latest.current()
  }, [gone, since, acting])
  useEffect(() => {
    const onFocus = () => {
      if (!acting.current) void latest.current()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      turn.current++
    }
  }, [acting])
  return { data, failed, load }
}

function Loading({ failed, onRetry }: { failed: string | null; onRetry: () => void }) {
  if (!failed) return <p className="mutedText" role="status">Loading…</p>
  return (
    <div className="stack">
      <p className="formError" role="alert">Could not load this. {failed}</p>
      <button className="secondaryButton alignStart" onClick={onRetry}>
        Try again
      </button>
    </div>
  )
}

function Bar({ messages, effect, onChat, children }: { messages: (string | null | false)[]; effect?: ReactNode; onChat: (() => void) | null; children?: ReactNode }) {
  return (
    <footer className="drawerBar">
      {effect}
      <div role="alert">
        {messages.map((m) => m && <p key={m} className="formError">{m}</p>)}
      </div>
      <div className="row">
        {onChat && (
          <button className="linkButton" onClick={onChat}>
            Open conversation
          </button>
        )}
        {children}
      </div>
    </footer>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="stack">
      <h3 className="sectionLabel">{title}</h3>
      {children}
    </section>
  )
}

function CardBody({ decision, id, gone, bots, onOpenChat, ...rest }: BodyProps & { decision: Decision }) {
  const { act, acting, busy, error } = useAct(rest)
  const { data, failed, load } = useRecord(async () => {
    const { items } = await api.chat(decision.chatId)
    return { card: items.find((i): i is ApprovalItem | QuestionItem => (i.kind === 'approval' || i.kind === 'question') && i.id === decision.id) ?? null }
  }, gone, decision.since, acting)
  const card = data?.card
  const who = nameIn(bots, card?.botId ?? decision.botId)
  const off = busy || gone
  const pending = card?.state === 'pending'

  const send = (post: () => Promise<unknown>) => act(async () => {
    await post()
    answerDrafts.delete(id)
    return true
  }, () => void load())

  return (
    <>
      <div className="drawerScroll">
        {!data ? <Loading failed={failed} onRetry={() => void load()} /> : !card ? (
          <p>This request is no longer in the conversation, so there is nothing to decide.</p>
        ) : (
          <>
            {!pending && <p>This request is no longer waiting for you.</p>}
            {card.kind === 'approval' && pending && <p>{permitWords(card, who)}</p>}
            {card.kind === 'approval' && isCut(card.body) && (
              <p className="drawerWarning">{card.plan ? 'This plan' : 'This input'} is longer than will-bot keeps, so only its first part is shown.</p>
            )}
            {card.kind === 'approval'
              ? <ApprovalCard item={card} who={who} busy={off} open onDecide={(d) => void send(() => api.decide(card.id, d))} />
              : <QuestionCard
                  item={card}
                  who={who}
                  busy={off}
                  draft={answerDrafts.get(id)}
                  onDraft={(d) => void answerDrafts.set(id, d)}
                  onAnswer={(answers: Answers) => send(() => api.answer(card.id, answers))}
                />}
          </>
        )}
      </div>
      <Bar messages={[gone && !busy && GONE, error]} onChat={() => onOpenChat(decision.chatId)} />
    </>
  )
}

function ItemBody({ decision, gone, bots, onOpenChat, ...rest }: BodyProps & { decision: Decision }) {
  const { act, busy, error } = useAct(rest)
  const off = busy || gone
  const link = safeLink(decision.link)
  const close = (status: 'done' | 'dropped') => void act(async () => {
    await api.patchItem(decision.id, { status })
    return true
  })
  return (
    <>
      <div className="drawerScroll">
        <Who bots={bots} id={decision.botId} more={[whenOf(decision.since)]} />
        {decision.detail && <p className="drawerText">{decision.detail}</p>}
        {link && (
          <a className="drawerLink" href={link} target="_blank" rel="noopener noreferrer">
            {link}
          </a>
        )}
        <p className="mutedText">Done and Dismiss only close this reminder. They don&apos;t approve, answer or send anything.</p>
      </div>
      <Bar messages={[gone && !busy && GONE, error]} onChat={() => onOpenChat(decision.chatId)}>
        <span className="drawerPush" />
        <button className="secondaryButton" disabled={off} onClick={() => close('dropped')}>
          Dismiss
        </button>
        <button className="primaryButton" disabled={off} onClick={() => close('done')}>
          Done
        </button>
      </Bar>
    </>
  )
}

function Who({ bots, id, more }: { bots: BotView[]; id: string; more: (string | null | false)[] }) {
  const bot = bots.find((b) => b.id === id)
  const name = nameIn(bots, id)
  return (
    <div className="drawerWho">
      <Avatar id={bot?.template ?? id} name={name} src={bot?.avatar} size={28} />
      <span>{[name, ...more].filter(Boolean).join(' · ')}</span>
    </div>
  )
}

type RunBodyProps = BodyProps & { runId: string; title: string; chatId: string | null; since: string | null }

function RunBody({ id, runId, title, chatId, since, gone, bots, onOpenChat, ...rest }: RunBodyProps) {
  const { act, acting, busy, error, setError } = useAct(rest)
  const [notice, setNotice] = useState<string | null>(null)
  const [note, setNote] = useState(() => notes.get(id) ?? '')
  const [stopping, setStopping] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  // The question the user is looking at. A newer one has to be opened before it can be decided.
  const [seen, setSeen] = useState<string | null>(null)
  const { data: view, failed, load } = useRecord(() => api.run(runId), gone, since, acting, (before, fresh) => {
    const stale = staleWords(before, fresh)
    if (!stale) return
    setNotice(stale)
    setStopping(false)
    setSeen((id) => id ?? before.run.ask?.id ?? null)
  })

  const talkTo = chatId ?? [view?.run.requesterId, view?.run.employeeId].find((b) => bots.some((x) => x.id === b)) ?? null
  const onChat = talkTo ? () => onOpenChat(talkTo) : null
  if (!view) {
    return (
      <>
        <div className="drawerScroll">
          <Loading failed={failed} onRetry={() => void load()} />
        </div>
        <Bar messages={[gone && GONE]} onChat={onChat} />
      </>
    )
  }

  const offers = offersOf(view)
  const off = busy || gone
  const ask = view.run.ask?.id ?? null
  const isNewer = ask !== null && seen !== null && ask !== seen
  const type = (text: string) => {
    setNote(text)
    if (text) notes.set(id, text)
    else notes.delete(id)
  }
  const decide = (decision: HumanDecision) => {
    if (decision === 'revise' && !note.trim()) {
      setError(offers.note === 'answer' ? 'Write your answer first.' : 'Write what to change first.')
      field.current?.focus()
      return
    }
    setNotice(null)
    void act(async () => {
      await api.decideRun(runId, ask ?? '', decision, decision === 'cancel' ? '' : note.trim())
      notes.delete(id)
      return true
    }, () => void load())
  }

  return (
    <>
      <div className="drawerScroll">
        <RunFacts view={view} title={title} bots={bots} />
        {offers.note && (
          <div className="stack">
            <label className="fieldLabel" htmlFor="drawer-note">
              {offers.note === 'answer' ? 'Your answer' : 'What to change'}
            </label>
            <textarea id="drawer-note" ref={field} className="field" rows={4} maxLength={10_000} readOnly={off} value={note} onChange={(e) => type(e.target.value)} />
          </div>
        )}
      </div>
      <Bar
        messages={[isNewer ? NEWER : error ?? notice ?? (gone && !busy && GONE)]}
        onChat={onChat}
        effect={offers.approve && !stopping && !isNewer && (
          <div className="drawerEffect">
            <strong>If you approve:</strong> {approveWords(view, bots)}
            {note.trim() && ' Your note is kept with the approval. It does not ask for changes.'}
          </div>
        )}
      >
        {offers.cancel && !stopping && !isNewer && (
          <button className="linkButton" disabled={off} onClick={() => setStopping(true)}>
            Cancel task
          </button>
        )}
        <span className="drawerPush" />
        {isNewer ? (
          <button className="primaryButton" disabled={off} onClick={() => {
            setSeen(ask)
            setNotice(null)
            setError(null)
          }}>
            Decide on this version
          </button>
        ) : offers.cancel && stopping ? (
          <div className="drawerStop" role="group" aria-label="Cancel this task?">
            <p>{cancelWords(view)}</p>
            <div className="row">
              <button className="secondaryButton" disabled={busy} autoFocus onClick={() => setStopping(false)}>
                Keep the task
              </button>
              <button className="dangerButton" disabled={off} onClick={() => decide('cancel')}>
                Yes, cancel task
              </button>
            </div>
          </div>
        ) : (
          <>
            {offers.note && (
              <button className={offers.approve ? 'secondaryButton' : 'primaryButton'} disabled={off} onClick={() => decide('revise')}>
                {offers.note === 'answer' ? 'Answer' : 'Request changes'}
              </button>
            )}
            {offers.approve && (
              <button className="primaryButton" disabled={off} onClick={() => decide('accept')}>
                {offers.approve === 'draft' ? 'Approve draft' : 'Approve and go on'}
              </button>
            )}
          </>
        )}
      </Bar>
    </>
  )
}

// Everything the user needs to judge a task, all of it from its records.
function RunFacts({ view, title, bots }: { view: RunView; title: string; bots: BotView[] }) {
  const { run, steps, draft, problems, children } = view
  const { brief } = run
  const waiting = run.status === 'waiting_human'
  const blocked = isBlockedReport(view)
  const version = versionOf(steps)
  const questions = waiting ? openQuestions(steps) : []
  const question = waiting ? askOf(run, steps)?.question : null
  const exceptions = exceptionsOf(view)
  const changes = waiting && draft !== null ? changesOf(steps) : null
  const help = helpOf(steps)
  const withheld = draft === null && latestArtifact(steps) !== null
  const lastError = run.status === 'failed' ? steps.findLast((s) => s.error)?.error : null
  const files = [...brief.sources.map((s) => s.name), ...brief.background.map((b) => `${b.file.name} (accepted earlier without passing)`)]

  return (
    <>
      <Who bots={bots} id={run.employeeId} more={version ? [`Draft ${version.number}`, whenOf(version.at)] : [whenOf(run.createdAt)]} />

      {!waiting && (
        <Section title={STATUS_WORDS[run.status]}>
          {isOver(run.status) && <p className="drawerText">{endWords(run, steps)}</p>}
          {lastError && <p className="mutedText">Last error: {lastError}</p>}
        </Section>
      )}

      {blocked ? (
        <>
          <Section title="Why it stopped">
            <ul className="drawerList">{questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
          </Section>
          <Section title="How to go on">
            <ol className="drawerList">
              <li>Get a complete export that fixes the points above.</li>
              <li>Start a new task with it.</li>
            </ol>
            <p className="mutedText">This task keeps the files it was given, so a new export can&apos;t be added to it and an answer would not change the result.</p>
          </Section>
        </>
      ) : waiting && (
        <Section title="Why it needs you">
          <p className="drawerText">{REASON_WORDS[run.reason ?? 'max_attempts']}</p>
          {question && <p className="drawerText">{question}</p>}
          {questions.length > 0 && <ul className="drawerList">{questions.map((q, i) => <li key={i}>{q}</li>)}</ul>}
        </Section>
      )}

      {problems.length > 0 && (
        <div className="drawerWarning">
          <strong>This task did not follow its workflow. Check the result before you use it.</strong>
          <ul className="drawerList">{problems.map((p, i) => <li key={i}>{p.goal === brief.goal ? '' : `${p.goal} `}{p.text}</li>)}</ul>
        </div>
      )}
      {exceptions.length > 0 && (
        <p className="drawerWarning">Approving accepts this draft though not everything passed. Not passed: {exceptions.map(failureWords).join('; ')}.</p>
      )}

      {changes && (
        <Section title="What changed">
          {changes.request && <p className="drawerText">You asked: {changes.request}</p>}
          {changes.fixed.length > 0 && <p className="drawerText">Failed in the draft before, passes now: {changes.fixed.join('; ')}.</p>}
        </Section>
      )}

      {draft !== null && version && (
        <Section title={run.status === 'succeeded' ? 'The file' : `Draft ${version.number}`}>
          <DraftText name={version.name} text={draft} />
        </Section>
      )}
      {withheld && !blocked && <p className="drawerWarning">The draft is withheld, because it does not match a complete export.</p>}
      {run.status === 'succeeded' && brief.report && draft !== null && (
        <a className="drawerLink" href={`/api/runs/${run.id}/report`} target="_blank" rel="noopener noreferrer">
          Open the report
        </a>
      )}

      {!blocked && version && (version.verdicts.length > 0 || version.unusable.length > 0) && (
        <Section title="Checks and review">
          {version.unusable.length > 0 && <p className="drawerText">The review could not be used: {version.unusable.join(' ')}</p>}
          <ul className="drawerList plain">{version.verdicts.map((v, i) => <VerdictLine key={i} verdict={v} />)}</ul>
        </Section>
      )}

      {help.length > 0 && (
        <Section title="Work by others">
          <ul className="drawerList plain">
            {help.map((h, i) => (
              <li key={i}>
                {helpWords(h)}
                {openIn(h).length > 0 && <p className="mutedText">Not passed: {openIn(h).map(failureWords).join('; ')}</p>}
                {h.status === 'succeeded' && h.runId && <PartText runId={h.runId} name={h.artifact?.name ?? ''} />}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {!waiting && !isOver(run.status) && (
        <Section title="So far">
          <ul className="drawerList plain">
            {steps.filter((s) => s.node !== 'child').map((s) => <li key={s.id}>{NODE_WORDS[s.node]} {s.attempt}: {s.status === 'running' ? 'working on it' : s.error ?? 'finished'}</li>)}
            {children.filter((c) => !isOver(c.run.status)).map((c) => <li key={c.run.id}>{nameIn(bots, c.run.employeeId)}, {STATUS_WORDS[c.run.status].toLowerCase()}: {c.run.brief.goal}</li>)}
          </ul>
        </Section>
      )}

      <dl className="drawerFacts">
        {brief.goal !== title && <Fact name="Goal">{brief.goal}</Fact>}
        <Fact name="Asked by">{run.requesterId ? nameIn(bots, run.requesterId) : 'You'}</Fact>
        <Fact name="Reviewer">{brief.criteria.length === 0 ? 'None, only code checks' : run.reviewerId ? nameIn(bots, run.reviewerId) : 'None'}</Fact>
        <Fact name="Sources">{files.length ? files.join(', ') : 'None were given'}</Fact>
        {brief.report && <Fact name="Report on">{brief.report.site}, {brief.report.environment}, cutoff {brief.report.cutoff}</Fact>}
        {brief.playbook && <Fact name="Playbook">{brief.playbook.file}</Fact>}
        {run.deliveredPath && !withheld && <Fact name="Saved at">{run.deliveredPath}</Fact>}
      </dl>
    </>
  )
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function VerdictLine({ verdict: v }: { verdict: Verdict }) {
  return (
    <li>
      <span className={`testMark${v.pass ? ' pass' : ' fail'}`} aria-hidden="true">{v.pass ? '✓' : '✗'}</span>{' '}
      <span className="visuallyHidden">{v.pass ? 'Passed: ' : 'Not passed: '}</span>
      {v.title}
      {!v.pass && v.findings.map((f, i) => (
        <p key={i} className="mutedText">
          {f.quote && <q>{f.quote}</q>} {f.problem} Fix: {f.fix}
        </p>
      ))}
    </li>
  )
}

function DraftText({ name, text }: { name: string; text: string }) {
  return (
    <div className="drawerDraft" role="region" aria-label={name} tabIndex={0}>
      <p className="mutedText">{name}</p>
      {/\.md$/i.test(name) ? <Markdown text={text} /> : <div className="drawerText">{text}</div>}
    </div>
  )
}

// A part another employee made. Its text is read only when the user asks for it.
function PartText({ runId, name }: { runId: string; name: string }) {
  const [text, setText] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const read = async () => {
    setProblem(null)
    try {
      const { draft } = await api.run(runId)
      if (draft === null) setProblem('This file can’t be shown.')
      else setText(draft)
    } catch (cause) {
      setProblem(messageOf(cause))
    }
  }
  return (
    <details onToggle={(e) => e.currentTarget.open && text === null && void read()}>
      <summary>Show the file</summary>
      {text !== null ? <DraftText name={name} text={text} /> : <p className={problem ? 'formError' : 'mutedText'}>{problem ?? 'Loading…'}</p>}
    </details>
  )
}
