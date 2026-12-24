import './usage.css'
import { useEffect, useRef } from 'react'
import { getAccount, useAccount } from '../../os/account'
import type { MenuItem } from '../../os/ContextMenu'
import { noOllamaPlan, usageRows, type UsageRow } from '../../data/agentUsage'
import { connectedOf, getUsage, refreshUsage, useUsage } from '../../data/agentUsageLive'
import { ProviderIcon } from '../ProviderIcon'

// What is left of each connected provider, at the top of the account menu (PageLayout.tsx), and
// the dot on the account when one of them needs attention.

/** Keeps the numbers fresh without polling: as the page loads, and when a reply ends. `running`: the threads answering now. */
export function useUsageRefresh(running: string[]) {
  const account = useAccount()
  useEffect(() => refreshUsage(), [account])
  const before = useRef<string[]>([])
  const key = running.join(' ')
  useEffect(() => {
    const now = key ? key.split(' ') : []
    if (before.current.some((id) => !now.includes(id))) refreshUsage(true)
    before.current = now
  }, [key])
}

/** What needs attention, in words, or null. */
export function useUsageAlert(): { text: string; out: boolean } | null {
  const usage = useUsage()
  const rows = usageRows(connectedOf(useAccount()), usage).filter((r) => r.alert)
  return rows.length ? { text: rows.map((r) => r.alert).join('. '), out: rows.some((r) => !r.goesOn && (r.tone === 'out' || r.bars.some((b) => b.tone === 'out'))) } : null
}

/** The menu's block, a row per provider connected as it opens; empty without any. Asks for fresh numbers, which land in the open menu. */
export function usageMenu(onOpen: () => void): MenuItem[] {
  refreshUsage()
  const rows = usageRows(connectedOf(getAccount()), getUsage()).filter((r) => r.id !== 'ollama' || !noOllamaPlan(getUsage()))
  return rows.length ? [...rows.map((r) => ({ label: r.name, content: <UsageLine row={r} />, onSelect: onOpen })), { separator: true as const }] : []
}

function UsageLine({ row: first }: { row: UsageRow }) {
  const usage = useUsage()
  // The row the menu opened with keeps its place, whatever changes meanwhile.
  const row = usageRows(connectedOf(useAccount()), usage).find((r) => r.id === first.id) ?? first
  return (
    <span className={`agu ${row.kind === 'plan' ? 'is-plan' : ''} ${usage.busy ? 'is-busy' : ''}`}>
      <span className="agu-seen" aria-hidden title={row.spoken}>
        <ProviderIcon group={row.icon} size={15} />
        <span className="agu-text">
          <span className="agu-head">
            <span className="agu-name">{row.name}</span>
            <span className={`agu-note is-${row.tone}`}>{row.note}</span>
          </span>
          {row.bars.length > 0 && (
            <span className="agu-bars">
              {row.bars.map((b, k) => (
                <span key={k} className={`agu-bar is-${b.tone}`}>
                  <span>{b.label}</span>
                  <span className="agu-track">
                    <span style={{ width: `${b.used ?? 0}%` }} />
                  </span>
                  <span className="agu-fig">{b.text}</span>
                </span>
              ))}
            </span>
          )}
        </span>
      </span>
      <span className="agu-spoken">{row.spoken}</span>
    </span>
  )
}
