import { agentsPageMode } from '../os/agentsPageMode'
import type { AppId, WinState } from '../os/wm'
import { sectionOf, showAgentsSection, type SectionId } from './AgentsSettings'

// Where something in Agents points, decided in one place for the Agents window and the Agents page
// (/agents, src/os/agentsPageMode.ts). The window uses MvL OS as always: Settings opens the
// Settings app, other apps their windows. The page has no desktop, so it keeps what it can at home:
// Agents settings and the Settings sections it covers (Integrations' model keys are Providers,
// Notifications has an Agents section) open in the page, and only apps that live elsewhere (the
// Image Studio, Xed, Mail…) leave for MvL OS in a new tab, on buttons that say so (leaveLabel).
// AgentsPage.tsx routes every wm.open through pageTarget, so a new button can't jump out by
// accident; help texts name places with settingsWhere.

/** Settings app sections that are part of Agents settings on the page. */
const IN_PAGE: Record<string, SectionId | null> = { agents: null, integrations: 'providers', notifications: 'notifications' }

/**
 * What a request to open `app` does on the Agents page: an Agents settings section (null: the one
 * already asked for with showAgentsSection, Overview otherwise), or nothing here (it leaves).
 */
export function pageTarget(app: AppId, props?: WinState['props']): { section: SectionId | null } | null {
  if (app !== 'settings' || !props?.section || !(props.section in IN_PAGE)) return null
  // A bank's settings are a section of their own there.
  return { section: props.section === 'integrations' && props.sub === 'bank' ? 'bank' : IN_PAGE[props.section] }
}

/**
 * Opens a section of Agents settings: in the window, Settings → Agents at it (as always); on the
 * page, the page's own settings (pageTarget, through AgentsPage.tsx's open).
 */
export function openAgentsSettings(open: (app: AppId, props?: WinState['props']) => void, section: SectionId | 'general') {
  const id = sectionOf(section)
  if (id) showAgentsSection(id)
  open('settings', { section: 'agents', t: String(Date.now()) })
}

/**
 * The model keys (Settings → Integrations in MvL OS) and notifications (Settings → Notifications):
 * on the page, their Agents settings sections; in the window, the Settings app as before.
 */
export function openOsSettings(open: (app: AppId, props?: WinState['props']) => void, section: 'integrations' | 'notifications') {
  if (agentsPageMode()) return openAgentsSettings(open, IN_PAGE[section]!)
  open('settings', { section, t: String(Date.now()) })
}

/** A button's words for opening another app: on the page it leaves for MvL OS, so it says so. */
export const leaveLabel = (label: string) => (agentsPageMode() ? `${label} in MvL OS ↗` : label)

/** Where an Agents setting is, for help texts: "Settings → Agents → Images" in MvL OS, "Agents settings → Images" on the page. */
export const settingsWhere = (section: string) => (agentsPageMode() ? `Agents settings → ${section}` : `Settings → Agents → ${section}`)
