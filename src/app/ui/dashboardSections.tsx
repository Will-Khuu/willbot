'use client'

import { useRef, useState, type Ref } from 'react'
import type { Commitment, DashboardData, Decision, DecisionKind, Deliverable, NextRoutine, PastDecision, ReportPreview, Work } from '@/lib/dashboard'
import {
  capital, dueWords, followUpWords, pastWords, pulledWords, readyHoursWords, reminderText, reportHeadline, reportParts, waitingWords,
} from '@/lib/dashboardWords'
import { runWords } from '@/lib/routines'
import type { BotView } from '@/lib/types'
import { api } from './api'
import { botOf, Face, Mark, nameOf, Section, type DashIconName, type OpenDrawer, type OpenEvent, type Tone } from './dashboardParts'
import { Icon } from './icons'

const FIRST_DECISIONS = 8
const FIRST_DELIVERABLES = 3

type Common = { bots: BotView[]; now: Date }

const KINDS: Record<DecisionKind, { word: string; button: string; icon: DashIconName; tone: Tone }> = {
  approval: { word: 'Permission', button: 'Review', icon: 'check', tone: 'attention' },
  plan: { word: 'Plan', button: 'Review', icon: 'check', tone: 'attention' },
  draft: { word: 'Approval', button: 'Review', icon: 'check', tone: 'attention' },
  question: { word: 'Question', button: 'Answer', icon: 'bubble', tone: 'info' },
  answers: { word: 'Question', button: 'Answer', icon: 'bubble', tone: 'info' },
  blocked: { word: 'Blocked', button: 'Resolve', icon: 'warning', tone: 'danger' },
  item: { word: 'To do', button: 'Review', icon: 'hand', tone: 'plain' },
}

export function DecisionList({ decisions, bots, now, onOpen }: Common & { decisions: Decision[]; onOpen: OpenDrawer }) {
  const [all, setAll] = useState(false)
  return (
    <div className="dashCard">
      <ul>
        {(all ? decisions : decisions.slice(0, FIRST_DECISIONS)).map((d, i) => {
          const kind = KINDS[d.kind]
          const due = dueWords(d.due, now)
          return (
            <li key={d.key} className="dashRow dashDecision">
              <Mark icon={kind.icon} tone={kind.tone} />
              <div className="dashText">
                <p className="dashMeta">
                  <span className={`dashKind ${kind.tone}`}>{kind.word}</span>
                  {due && <> · <span className={due === 'Overdue' ? 'dashLate' : undefined}>{due}</span></>}
                </p>
                <h3>{d.title}</h3>
                {d.detail && <p className="dashDetail oneLine">{d.detail}</p>}
                <p className="dashMeta">{nameOf(bots, d.botId)}</p>
              </div>
              <button
                type="button"
                className={`${i === 0 ? 'primaryButton' : 'secondaryButton'} dashRowButton`}
                aria-label={`${kind.button}: ${d.title}`}
                onClick={(e) => onOpen({ kind: 'decision', decision: d }, e.currentTarget)}
              >
                {kind.button}
              </button>
            </li>
          )
        })}
      </ul>
      {!all && decisions.length > FIRST_DECISIONS && (
        <button type="button" className="linkButton dashMore" onClick={() => setAll(true)}>Show all {decisions.length}</button>
      )}
    </div>
  )
}

type Assign = (botId: string, text?: string) => void

type ClearedProps = { commitments: Commitment[]; bots: BotView[]; now: Date; onAssign: Assign }

export function Cleared({ commitments, bots, now, onAssign }: ClearedProps) {
  const due = commitments.filter((c) => c.isDue)
  const first = due.find((c) => botOf(bots, c.botId))
  return (
    <div className="dashCard dashCleared">
      <Icon name="check" />
      <div className="dashText">
        <h3>Your decision queue is clear.</h3>
        {due.length > 0 && (
          <p className="dashDetail">
            {due.length === 1 ? '1 follow-up is due' : `${due.length} follow-ups are due`}: {(first ?? due[0]!).title}
          </p>
        )}
        {first && (
          <button type="button" className="linkButton dashLink strong" aria-label={`Draft reminder: ${first.title}`} onClick={() => onAssign(first.botId, reminderText(first, now))}>
            Draft reminder<Icon name="chevronRight" size={14} />
          </button>
        )}
      </div>
    </div>
  )
}

type WaitingProps = Common & {
  commitments: Commitment[]
  onAssign: Assign
  onOpenChat: (botId: string) => void
  onRefresh: () => Promise<void>
}

export function Waiting({ commitments, ...rest }: WaitingProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  // The row is gone once it is resolved, and the focus with it.
  const keepFocus = () => requestAnimationFrame(() => {
    if (document.activeElement === document.body) heading.current?.focus()
  })
  return (
    <Section id="dash-waiting" title="Waiting on others" headingRef={heading}>
      <div className="dashCard">
        {commitments.length === 0 ? <p className="mutedText dashNone">Nothing is waiting on anyone else.</p> : (
          <ul>{commitments.map((c) => <WaitingRow key={c.id} commitment={c} {...rest} onResolved={keepFocus} />)}</ul>
        )}
      </div>
    </Section>
  )
}

function WaitingRow({ commitment: c, bots, now, onAssign, onOpenChat, onRefresh, onResolved }: Omit<WaitingProps, 'commitments'> & { commitment: Commitment; onResolved: () => void }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const followUp = followUpWords(c, now)
  const reachable = botOf(bots, c.botId) !== undefined

  const resolve = async () => {
    setSaving(true)
    setError(null)
    try {
      await api.patchItem(c.id, { status: 'done' })
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
      return
    }
    // A failed refresh has its own banner.
    await onRefresh().catch(() => {})
    setSaving(false)
    onResolved()
  }

  return (
    <li className="dashWait">
      <div className="dashWaitTop">
        <h3>{c.title}</h3>
        {followUp && <span className={c.isDue ? 'dashFollowUp due' : 'dashFollowUp'}>{followUp}</span>}
      </div>
      {c.detail && <p className="dashDetail">{c.detail}</p>}
      <p className="dashMeta">{waitingWords(c.since, now)} · {nameOf(bots, c.botId)}</p>
      {error && <p className="formError" role="alert">Couldn’t mark this resolved. {error}</p>}
      <div className="dashActions">
        {reachable && (
          <>
            <button type="button" className={`linkButton dashLink${c.isDue ? ' strong' : ' quiet'}`} aria-label={`Draft reminder: ${c.title}`} onClick={() => onAssign(c.botId, reminderText(c, now))}>
              Draft reminder{c.isDue && <Icon name="chevronRight" size={14} />}
            </button>
            <button type="button" className="linkButton dashLink quiet" aria-label={`Open conversation: ${c.title}`} onClick={() => onOpenChat(c.botId)}>Open conversation</button>
          </>
        )}
        <button type="button" className="linkButton dashLink quiet" aria-label={`Mark resolved: ${c.title}`} disabled={saving} onClick={() => void resolve()}>
          {saving ? 'Saving…' : 'Mark resolved'}
        </button>
      </div>
    </li>
  )
}

export function Ready({ deliverables, bots, now, onOpen, onRefresh }: Common & { deliverables: Deliverable[]; onOpen: OpenDrawer; onRefresh: () => Promise<void> }) {
  const [all, setAll] = useState(false)
  const toggle = deliverables.length > FIRST_DELIVERABLES && (
    <button type="button" className="linkButton dashLink dashViewAll" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'View all'}</button>
  )
  return (
    <Section id="dash-ready" title="Ready to use" action={toggle}>
      <div className="dashCard">
        {deliverables.length === 0 ? <p className="mutedText dashNone">Finished work shows up here.</p> : (
          <ul>
            {(all ? deliverables : deliverables.slice(0, FIRST_DELIVERABLES)).map((d) => (
              <ReadyRow key={d.runId} deliverable={d} bots={bots} now={now} onOpen={onOpen} onRefresh={onRefresh} />
            ))}
          </ul>
        )}
      </div>
    </Section>
  )
}

function ReadyRow({ deliverable: d, bots, now, onOpen, onRefresh }: Common & { deliverable: Deliverable; onOpen: OpenDrawer; onRefresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const remove = async () => {
    setBusy(true)
    setFailed(null)
    try {
      await api.clearRun(d.runId)
      await onRefresh()
    } catch (e) {
      setFailed((e as Error).message)
    }
    setBusy(false)
  }
  const open = (e: OpenEvent) => onOpen({ kind: 'task', runId: d.runId, title: d.title }, e.currentTarget)
  const { report } = d
  return (
    <li className="dashReady">
      <div className="dashRow">
        <Mark icon={report ? 'chart' : 'file'} tone={report ? (report.ok ? 'success' : 'plain') : 'info'} />
        <div className="dashText">
          <h3>{d.title}</h3>
          <p className="dashMeta">{nameOf(bots, d.botId)} · Finished {pastWords(d.finishedAt, now)}</p>
          <p className="dashMeta">{d.file}</p>
          {d.exceptions && <p className="dashMeta dashLate">Accepted with open points</p>}
          {report && !report.ok && <p className="formError">This report can’t be used. {report.problem}</p>}
          {failed && <p className="formError" role="alert">{failed}</p>}
        </div>
        <div className="dashReadyActions">
          {report?.ok && (
            <a className="secondaryButton dashButton" href={`/api/runs/${encodeURIComponent(d.runId)}/report`} target="_blank" rel="noreferrer" aria-label={`Open report: ${d.title} (opens in a new tab)`}>
              Open report
            </a>
          )}
          <button type="button" className="linkButton dashLink" aria-label={`${report ? 'View task' : 'Open'}: ${d.title}`} onClick={open}>
            {report ? 'View task' : 'Open'}
          </button>
          <button type="button" className="iconButton" disabled={busy} title="Remove from this list. The file stays." aria-label={`Remove from Ready to use: ${d.title}`} onClick={() => void remove()}>
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>
      {report?.ok && <Preview preview={report.preview} now={now} />}
    </li>
  )
}

function Preview({ preview, now }: { preview: ReportPreview; now: Date }) {
  const parts = reportParts(preview)
  const hours = readyHoursWords(preview)
  return (
    <div className="dashPreview">
      <p className="dashHeadline">{reportHeadline(preview)}</p>
      {hours && <p className="dashDetail">{hours}</p>}
      {parts.length > 0 && (
        <>
          <div className="dashBar" aria-hidden="true">
            {parts.map((p) => <span key={p.kind} className={p.kind} style={{ flexGrow: p.count }} />)}
          </div>
          <ul className="dashLegend" aria-label="Overdue jobs by status">
            {parts.map((p) => <li key={p.kind}><span className={`dashSwatch ${p.kind}`} aria-hidden="true" />{p.count} {p.label}</li>)}
          </ul>
        </>
      )}
      <p className="dashMeta">
        {pulledWords(preview.pulled, now)}
        {preview.synthetic && <span className="statusPill">Made-up data</span>}
      </p>
    </div>
  )
}

// Everyone with a row of their own, at any depth.
const workers = (work: Work[]): string[] => work.flatMap((w) => [w.botId, ...workers(w.children)])

export function chattingBots(work: Work[], bots: BotView[]): BotView[] {
  const listed = new Set(workers(work))
  return bots.filter((b) => b.status === 'working' && !listed.has(b.id))
}

type ActivityProps = Common & {
  data: Pick<DashboardData, 'work' | 'routines'>
  onOpen: OpenDrawer
  onOpenChat: (botId: string) => void
}

export function Activity({ data, bots, now, onOpen, onOpenChat }: ActivityProps) {
  const chatting = chattingBots(data.work, bots)
  const empty = data.work.length + data.routines.length + chatting.length === 0
  return (
    <Section id="dash-activity" title="Team activity">
      <div className="dashCard">
        {empty ? <p className="mutedText dashNone">Nobody is working right now.</p> : (
          <ul>
            {data.work.map((w) => <WorkRow key={w.runId} work={w} bots={bots} onOpen={onOpen} />)}
            {chatting.map((b) => (
              <li key={b.id}>
                <button type="button" className="dashActivity" onClick={() => onOpenChat(b.id)}>
                  <Face bots={bots} id={b.id} />
                  <span className="dashText"><span className="dashActivityTitle">{b.name}</span><span className="dashMeta">Working in chat</span></span>
                </button>
              </li>
            ))}
            {data.routines.map((r) => <RoutineRow key={r.id} routine={r} bots={bots} now={now} />)}
          </ul>
        )}
      </div>
    </Section>
  )
}

function WorkRow({ work: w, bots, onOpen }: { work: Work; bots: BotView[]; onOpen: OpenDrawer }) {
  return (
    <li>
      <button type="button" className="dashActivity" onClick={(e) => onOpen({ kind: 'task', runId: w.runId, title: w.title }, e.currentTarget)}>
        <Face bots={bots} id={w.botId} />
        <span className="dashText">
          <span className="dashActivityTitle">{w.title}</span>
          <span className="dashMeta">
            {w.status === 'failed' && <span className="statusPill bad">Failed</span>}
            {nameOf(bots, w.botId)} · {w.line}
          </span>
        </span>
      </button>
      {w.children.length > 0 && <ul className="dashChildren">{w.children.map((c) => <WorkRow key={c.runId} work={c} bots={bots} onOpen={onOpen} />)}</ul>}
    </li>
  )
}

function RoutineRow({ routine: r, bots, now }: Common & { routine: NextRoutine }) {
  return (
    <li className="dashActivity">
      <Mark icon="clock" tone="plain" />
      <span className="dashText">
        <span className="dashActivityTitle">{r.name}</span>
        <span className="dashMeta">{nameOf(bots, r.botId)} · {capital(runWords(new Date(r.at), now))}</span>
      </span>
    </li>
  )
}

const DECIDED: Record<PastDecision['decision'], string> = { accept: 'Approved', revise: 'Changes requested', answer: 'Answered' }

export function Recent({ recent, bots, now, onOpen }: Common & { recent: PastDecision[]; onOpen: OpenDrawer }) {
  return (
    <Section id="dash-recent" title="Recent decisions">
      <div className="dashCard">
        <ul>
          {recent.map((r) => (
            <li key={`${r.runId}:${r.at}`} className="dashRow">
              <div className="dashText">
                <h3>{r.title}</h3>
                <p className="dashMeta">{DECIDED[r.decision]} · {nameOf(bots, r.botId)} · {pastWords(r.at, now)}</p>
              </div>
              <button type="button" className="linkButton dashLink" aria-label={`View task: ${r.title}`} onClick={(e) => onOpen({ kind: 'task', runId: r.runId, title: r.title }, e.currentTarget)}>View task</button>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  )
}

type NeedsProps = Common & { data: DashboardData; stale: boolean; headingRef: Ref<HTMLHeadingElement>; onOpen: OpenDrawer; onAssign: Assign }

export function Needs({ data, stale, headingRef, bots, now, onOpen, onAssign }: NeedsProps) {
  const { decisions, commitments } = data
  return (
    <Section id="dash-needs" title="Needs you" count={decisions.length} headingRef={headingRef}>
      {decisions.length > 0 ? <DecisionList decisions={decisions} bots={bots} now={now} onOpen={onOpen} />
        : stale ? <div className="dashCard"><p className="mutedText dashNone">Nothing needed you at the last refresh. There may be something new.</p></div>
        : <Cleared commitments={commitments} bots={bots} now={now} onAssign={onAssign} />}
    </Section>
  )
}
