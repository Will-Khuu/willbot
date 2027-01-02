'use client'

import { useState, type DragEvent, type KeyboardEvent } from 'react'
import { listTime } from '@/lib/chatlog'
import { inSidebar, moveBeside, neighbour, rosterOrder } from '@/lib/roster'
import type { Account, BotView } from '@/lib/types'
import type { Usage } from '@/lib/usage'
import { NeedsYou } from './NeedsYou'
import { Avatar } from './Avatar'
import { Icon } from './icons'
import { UpdateNote } from './UpdateNote'
import { UsageMeter } from './UsageMeter'

// Hidden for now. Employees still follow the saved handbook and use their plugins.
const SHOW_HANDBOOK_AND_PLUGINS = false

type Props = {
  // The team. Retired employees are listed apart from it.
  bots: BotView[]
  retired: BotView[]
  selectedId: string | null
  pluginsOpen: boolean
  phoneOpen: boolean
  handbookOpen: boolean
  usage: Usage | null
  now: number
  user: string | null
  account: Account | undefined
  isUnread: (bot: BotView) => boolean
  onSelect: (id: string) => void
  onItemChanged: () => void
  dashboardOpen: boolean
  // Decisions waiting for the user. Null until known.
  decisions: number | null
  onDashboard: () => void
  onReorder: (order: string[]) => void
  onPin: (id: string, pinned: boolean) => void
  marketplaceOpen: boolean
  onMarketplace: () => void
  onPlugins: () => void
  onPhone: () => void
  onHandbook: () => void
}

function matches(b: BotView, q: string): boolean {
  return [b.name, b.job, b.last?.text ?? ''].some((s) => s.toLowerCase().includes(q))
}

function preview(b: BotView, nameOf: (id: string) => string): { text: string; tone: string } {
  if (b.status !== 'idle') return { text: b.status === 'working' ? `${b.statusLine}…` : b.statusLine, tone: b.status }
  const last = b.last
  if (!last) return { text: b.job, tone: 'empty' }
  if (last.who === 'user') return { text: `You: ${last.text}`, tone: 'idle' }
  if (last.who === 'teammate') return { text: `${nameOf(last.from)}: ${last.text}`, tone: 'idle' }
  return { text: last.text, tone: 'idle' }
}

function Me({ user, account }: { user: string | null; account: Account | undefined }) {
  const name = user ?? 'You'
  // A personal account's organization is only its email again.
  const team = account?.email && account.organization?.includes(account.email) ? undefined : account?.organization
  const rows = [['Email', account?.email], ['Organization', team], ['Plan', account?.plan]].filter(([, value]) => value)
  return (
    <div className="popWrap footRow meRow" tabIndex={0} aria-describedby="me-pop">
      <span className="footIcon meAvatar">
        <Icon name="person" size={16} />
      </span>
      <span className="footLabel">{name}</span>
      <div id="me-pop" className="usagePop mePop" role="tooltip">
        <p className="usagePopTitle">{name}</p>
        {rows.length > 0 && (
          <dl>
            {rows.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  )
}

// A folded group below the team. It opens for a search, and for the chat on screen.
function Apart({ title, bots, selectedId, searching, onSelect }: { title: string; bots: BotView[]; selectedId: string | null; searching: boolean; onSelect: (id: string) => void }) {
  if (bots.length === 0) return null
  return (
    <li>
      <details open={searching || bots.some((b) => b.id === selectedId) ? true : undefined}>
        <summary className="mutedText">{title} ({bots.length})</summary>
        <ul>
          {bots.map((b) => (
            <li key={b.id} className="employeeItem">
              <button
                className={`employeeRow${b.id === selectedId ? ' selected' : ''}`}
                aria-current={b.id === selectedId ? 'page' : undefined}
                aria-label={[b.name, title.toLowerCase(), b.needs ? `${b.needs} waiting for you` : null].filter(Boolean).join(', ')}
                title={b.name}
                onClick={() => onSelect(b.id)}
              >
                <Avatar id={b.template ?? b.id} name={b.name} src={b.avatar} needs={b.needs} />
                <span className="employeeText">
                  <span className="employeeName">{b.name}</span>
                  <span className="employeePreview empty">{b.job}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </details>
    </li>
  )
}

export function Roster(props: Props) {
  const { bots, retired, selectedId, usage, now, isUnread } = props
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const found = rosterOrder(bots.filter((b) => matches(b, q)))
  const shown = found.filter((b) => inSidebar(b, isUnread(b)))
  const away = found.filter((b) => !shown.includes(b))
  const chatOpen = !props.pluginsOpen && !props.phoneOpen && !props.handbookOpen && !props.marketplaceOpen && !props.dashboardOpen
  const [dragged, setDragged] = useState<string | null>(null)
  const [drop, setDrop] = useState<{ id: string; side: 'before' | 'after' } | null>(null)

  const overRow = (e: DragEvent<HTMLElement>, id: string) => {
    if (!dragged) return
    const box = e.currentTarget.getBoundingClientRect()
    const side = e.clientY < box.top + box.height / 2 ? 'before' : 'after'
    const moves = moveBeside(bots, dragged, id, side) !== null
    if (moves) e.preventDefault()
    if (drop?.id !== id || drop.side !== side || !moves) setDrop(moves ? { id, side } : null)
  }
  const endDrag = () => {
    setDragged(null)
    setDrop(null)
  }
  const dropRow = (e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    const order = dragged && drop && moveBeside(bots, dragged, drop.id, drop.side)
    if (order) props.onReorder(order)
    endDrag()
  }
  const moveByKey = (e: KeyboardEvent, id: string) => {
    if (!e.altKey || q || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    const up = e.key === 'ArrowUp'
    const beside = neighbour(shown, id, up ? -1 : 1)
    const order = beside && moveBeside(bots, id, beside, up ? 'before' : 'after')
    if (order) props.onReorder(order)
  }
  const shownRetired = retired.filter((b) => matches(b, q))
  const nameOf = (id: string) => [...bots, ...retired].find((b) => b.id === id)?.name ?? id

  return (
    <nav className="sidebar" aria-label="Employees">
      <div className="sidebarHead">
        <button
          className="iconButton"
          aria-label="Hire an employee"
          data-tip="Hire an employee"
          aria-current={props.marketplaceOpen ? 'page' : undefined}
          onClick={props.onMarketplace}
        >
          <Icon name="plus" />
        </button>
      </div>

      <div className="searchBox">
        <Icon name="search" size={16} />
        <label htmlFor="employee-search" className="visuallyHidden">
          Search employees
        </label>
        <input
          id="employee-search"
          type="search"
          placeholder="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
        />
      </div>

      <button
        id="dashboard-button"
        className={`footRow dashboardRow${props.dashboardOpen ? ' selected' : ''}`}
        aria-current={props.dashboardOpen ? 'page' : undefined}
        aria-label={props.decisions ? `Dashboard, ${props.decisions} ${props.decisions === 1 ? 'needs' : 'need'} you` : 'Dashboard'}
        title="Dashboard"
        onClick={props.onDashboard}
      >
        <span className="footIcon">
          <Icon name="dashboard" size={18} />
        </span>
        <span className="footLabel">Dashboard</span>
        {props.decisions ? <span className="dashboardCount">{props.decisions}</span> : null}
      </button>

      {!props.dashboardOpen && <NeedsYou bots={[...bots, ...retired]} now={now} onSelect={props.onSelect} onChanged={props.onItemChanged} />}

      <ul className="employeeList">
        {shown.map((b) => {
          const line = preview(b, nameOf)
          const unread = isUnread(b)
          const current = b.id === selectedId && chatOpen
          return (
            <li
              key={b.id}
              className={['employeeItem', b.id === dragged && 'dragged', b.id === drop?.id && `drop-${drop.side}`].filter(Boolean).join(' ')}
              draggable={!q}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', b.name)
                setDragged(b.id)
              }}
              onDragOver={(e) => overRow(e, b.id)}
              onDrop={dropRow}
              onDragEnd={endDrag}
            >
              <button
                className={`employeeRow${current ? ' selected' : ''}`}
                aria-current={current ? 'page' : undefined}
                aria-label={[b.name, b.pinned ? 'pinned' : null, b.status === 'idle' ? null : b.statusLine, b.needs ? `${b.needs} waiting for you` : null, unread ? 'new messages' : null].filter(Boolean).join(', ')}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                title={b.name}
                onKeyDown={(e) => moveByKey(e, b.id)}
                onClick={() => props.onSelect(b.id)}
              >
                <Avatar id={b.template ?? b.id} name={b.name} src={b.avatar} status={b.status} needs={b.needs} />
                <span className="employeeText">
                  <span className="employeeTop">
                    <span className="employeeName">{b.name}</span>
                    {b.pinned && <Icon name="pin" size={14} className="pinnedMark" />}
                    {b.last && <span className="employeeTime">{listTime(b.last.at, new Date(now))}</span>}
                  </span>
                  <span className="employeeBottom">
                    <span className={`employeePreview ${line.tone}`}>{line.text}</span>
                    {unread && <span className="unreadDot" />}
                  </span>
                </span>
              </button>
              <button
                className="pinButton"
                aria-label={`${b.pinned ? 'Unpin' : 'Pin'} ${b.name}`}
                title={b.pinned ? 'Unpin' : 'Pin to top'}
                onClick={() => props.onPin(b.id, !b.pinned)}
              >
                <Icon name={b.pinned ? 'unpin' : 'pin'} size={16} />
              </button>
            </li>
          )
        })}
        {found.length + shownRetired.length === 0 && <li className="mutedText searchEmpty">No employee matches “{query.trim()}”.</li>}
        <Apart title="Hidden" bots={away} selectedId={chatOpen ? selectedId : null} searching={q !== ''} onSelect={props.onSelect} />
        <Apart title="Retired" bots={shownRetired} selectedId={chatOpen ? selectedId : null} searching={q !== ''} onSelect={props.onSelect} />
      </ul>

      <div className="sidebarFoot">
        <UpdateNote />
        {SHOW_HANDBOOK_AND_PLUGINS && (
          <button
            className={`footRow${props.handbookOpen ? ' selected' : ''}`}
            aria-current={props.handbookOpen ? 'page' : undefined}
            title="Handbook"
            onClick={props.onHandbook}
          >
            <span className="footIcon">
              <Icon name="file" size={18} />
            </span>
            <span className="footLabel">Handbook</span>
          </button>
        )}
        <button className={`footRow${props.phoneOpen ? ' selected' : ''}`} aria-current={props.phoneOpen ? 'page' : undefined} title="Phone (Telegram)" onClick={props.onPhone}>
          <span className="footIcon"><Icon name="phone" size={18} /></span>
          <span className="footLabel">Phone (Telegram)</span>
        </button>
        {SHOW_HANDBOOK_AND_PLUGINS && (
          <button
            className={`footRow${props.pluginsOpen ? ' selected' : ''}`}
            aria-current={props.pluginsOpen ? 'page' : undefined}
            title="Plugins"
            onClick={props.onPlugins}
          >
            <span className="footIcon">
              <Icon name="plug" size={18} />
            </span>
            <span className="footLabel">Plugins</span>
          </button>
        )}
        <UsageMeter usage={usage} now={now} />
        <Me user={props.user} account={props.account} />
      </div>
    </nav>
  )
}
