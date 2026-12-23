'use client'

import { useState } from 'react'
import { listTime } from '@/lib/chatlog'
import type { BotView } from '@/lib/types'
import type { Usage } from '@/lib/usage'
import { NeedsYou } from './NeedsYou'
import { Avatar } from './Avatar'
import { Icon } from './icons'
import { UpdateNote } from './UpdateNote'
import { UsageMeter } from './UsageMeter'

type Props = {
  bots: BotView[]
  selectedId: string | null
  pluginsOpen: boolean
  phoneOpen: boolean
  handbookOpen: boolean
  usage: Usage | null
  now: number
  user: string | null
  isUnread: (bot: BotView) => boolean
  onSelect: (id: string) => void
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

export function Roster(props: Props) {
  const { bots, selectedId, usage, now, isUnread } = props
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  // Sorting is stable, so each group keeps the team's own order.
  const shown = bots.filter((b) => matches(b, q)).sort((a, b) => Number(b.pinned) - Number(a.pinned))
  const nameOf = (id: string) => bots.find((b) => b.id === id)?.name ?? id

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

      <NeedsYou bots={bots} now={now} onSelect={props.onSelect} />

      <ul className="employeeList">
        {shown.map((b) => {
          const line = preview(b, nameOf)
          const unread = isUnread(b)
          const current = b.id === selectedId && !props.pluginsOpen && !props.phoneOpen && !props.handbookOpen && !props.marketplaceOpen
          return (
            <li key={b.id} className="employeeItem">
              <button
                className={`employeeRow${current ? ' selected' : ''}`}
                aria-current={current ? 'page' : undefined}
                aria-label={[b.name, b.pinned ? 'pinned' : null, b.status === 'idle' ? null : b.statusLine, unread ? 'new messages' : null].filter(Boolean).join(', ')}
                title={b.name}
                onClick={() => props.onSelect(b.id)}
              >
                <Avatar id={b.template ?? b.id} name={b.name} src={b.avatar} status={b.status} />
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
        {shown.length === 0 && <li className="mutedText searchEmpty">No employee matches “{query.trim()}”.</li>}
      </ul>

      <div className="sidebarFoot">
        <UpdateNote />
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
        <button className={`footRow${props.phoneOpen ? ' selected' : ''}`} aria-current={props.phoneOpen ? 'page' : undefined} title="Phone (Telegram)" onClick={props.onPhone}>
          <span className="footIcon"><Icon name="phone" size={18} /></span>
          <span className="footLabel">Phone (Telegram)</span>
        </button>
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
        <UsageMeter usage={usage} now={now} />
        <div className="footRow meRow" title={props.user ?? 'You'}>
          <span className="footIcon meAvatar">
            <Icon name="person" size={16} />
          </span>
          <span className="footLabel">{props.user ?? 'You'}</span>
        </div>
      </div>
    </nav>
  )
}
