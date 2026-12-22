import { Workshop } from '../widgets/platform/Workshop'
import type { ReactNode } from 'react'
import { CalendarApp } from '../apps/calendar/Calendar'
import { ContactsApp } from '../apps/contacts/Contacts'
import { Contact } from '../apps/Contact'
import { Cv } from '../apps/Cv'
import { gameLinkItems, Games } from '../apps/games/Games'
import { gameInfo } from '../apps/games/catalog'
import { installedLauncher } from '../data/artifactApps'
import { getLaunchers } from '../data/launchers'
import { KeysNote } from '../apps/KeysNote'
import { Notebook } from '../apps/Notebook'
import { Notes } from '../apps/Notes'
import { LinkForge } from '../apps/LinkForge'
import { McServer } from '../apps/McServer'
import { Projects } from '../apps/Projects'
import { Settings } from '../apps/Settings'
import { WidgetHost } from '../widgets/registry'
import { Recents } from '../apps/Recents'
import { Terminal, terminalMenu, terminalTitle } from '../apps/Terminal'
import { Files } from '../apps/Files'
import { Viewer } from '../apps/Viewer'
import { Preview, previewTitle } from '../apps/Preview'
import { Player, playerTitle } from '../apps/Player'
import { Amp, ampTitle } from '../apps/Amp'
import { PdfViewer, pdfTitle } from '../apps/PdfViewer'
import { Office, officeTitle } from '../apps/Office'
import { Archive, archiveTitle } from '../apps/Archive'
import { Zed } from '../apps/Zed'
import { Agents } from '../apps/Agents'
import { ImageStudioApp } from '../apps/ImageStudioApp'
import { Artifacts } from '../apps/Artifacts'
import { VideoStudio } from '../apps/video/VideoStudio'
import { Mail, mailMenu } from '../apps/mail/Mail'
import { Photos } from '../apps/photos/Photos'
import { TasksApp } from '../apps/tasks/Tasks'
import { Weather } from '../apps/Weather'
import { Changelog } from '../apps/Changelog'
import { About } from '../apps/About'
import { Git } from '../apps/git/Git'
import { BankApp } from '../apps/bank/Bank'
import type { MenuItem } from './ContextMenu'
import { HANDLE } from './identity'
import type { AppId, useWM, WinState } from './wm'

export type AppMeta = {
  title: string
  dock: string
  /** One line for the launcher and Spotlight */
  blurb: string
  size: [number, number]
  chrome?: 'note'
  /** The window's own title, when it shows one file (its name), or a program set one (undefined: the usual) */
  titleOf?: (w: WinState) => string | undefined
  /** A size for a window opened with these props, when it differs from `size` (a game's window) */
  sizeOf?: (props: WinState['props']) => [number, number] | undefined
  render: (w: WinState) => ReactNode
  /** The app's own items at the top of its window menu */
  menu?: (w: WinState, wm: ReturnType<typeof useWM>) => MenuItem[]
  /** The app uses Ctrl or Alt with the mouse itself (a game's orders), so those keys don't move or resize its window */
  ownsModifierDrag?: boolean
}

/**
 * "<App> settings…" at the top of an app's window menu: its pane in Settings → Apps. `sub` picks
 * a part of the pane (a game's section); without one for this window, there is no item.
 */
const settingsMenu =
  (label: string | ((w: WinState) => string), section: string, sub?: (w: WinState) => string | null) =>
  (w: WinState, wm: ReturnType<typeof useWM>): MenuItem[] => {
    const part = sub?.(w)
    if (part === null) return []
    return [{ label: `${typeof label === 'string' ? label : label(w)} settings…`, onSelect: () => wm.open('settings', { section, sub: part, t: String(Date.now()) }) }]
  }
/** The games with settings of their own, in Settings → Apps → Games. */
const GAMES_WITH_SETTINGS = new Set(['pool', 'gladiator', 'empires'])
/** A game window's menu: its settings, and its direct link to play it without MvL OS. */
const gamesMenu = (w: WinState, wm: ReturnType<typeof useWM>): MenuItem[] => {
  const settings = settingsMenu((w) => gameInfo(w.props.game)?.name ?? 'Game', 'games', (w) => (w.props.game && GAMES_WITH_SETTINGS.has(w.props.game) ? w.props.game : null))(w, wm)
  const game = gameInfo(w.props.game)
  return game ? [...settings, ...(settings.length ? [{ separator: true as const }] : []), ...gameLinkItems(game.id)] : settings
}

export const APP_META: Record<AppId, AppMeta> = {
  widgetworkshop: { title: 'Widget Workshop', dock: 'Widgets', blurb: 'Clone, edit, build, preview and activate widget source', size: [780, 620], render: w => <Workshop win={w} /> },
  terminal: { title: `${HANDLE}@mvlos: ~`, dock: 'Terminal', blurb: 'A shell that actually works', size: [760, 500], titleOf: terminalTitle, render: (w) => <Terminal win={w} />, menu: terminalMenu },
  files: { title: 'Files', dock: 'Files', blurb: 'Browse the filesystem', size: [940, 600], render: (w) => <Files win={w} />, menu: settingsMenu('Files', 'files') },
  zed: { title: 'Xed', dock: 'Xed', blurb: 'Edit Markdown and text files', size: [960, 620], render: (w) => <Zed win={w} /> },
  preview: { title: 'Preview', dock: 'Preview', blurb: 'Pictures: zoom, rotate, slideshow', size: [900, 620], titleOf: previewTitle, render: (w) => <Preview win={w} />, menu: settingsMenu('Preview', 'preview') },
  player: { title: 'Player', dock: 'Player', blurb: 'Video', size: [800, 484], titleOf: playerTitle, render: (w) => <Player win={w} /> },
  amp: { title: 'Omamp', dock: 'Omamp', blurb: 'Music: MP3, FLAC and more, with an equalizer and a playlist', size: [500, 660], titleOf: ampTitle, render: (w) => <Amp win={w} />, menu: settingsMenu('Omamp', 'amp') },
  pdf: { title: 'PDF', dock: 'PDF', blurb: 'PDFs: pages, search, zoom', size: [860, 680], titleOf: pdfTitle, render: (w) => <PdfViewer win={w} />, menu: settingsMenu('PDF', 'pdf') },
  archive: { title: 'Archive', dock: 'Archive', blurb: 'What is in a ZIP, without unpacking it', size: [820, 560], titleOf: archiveTitle, render: (w) => <Archive win={w} /> },
  office: { title: 'Office', dock: 'Office', blurb: 'Word, Excel and PowerPoint files, in OnlyOffice', size: [1100, 720], titleOf: officeTitle, render: (w) => <Office win={w} /> },
  newdoc: { title: 'New document', dock: 'New Document', blurb: 'A blank Word document in Seafile, to write in', size: [1100, 720], titleOf: officeTitle, render: (w) => <Office win={w} kind="docx" /> },
  newsheet: { title: 'New spreadsheet', dock: 'New Spreadsheet', blurb: 'A blank Excel spreadsheet in Seafile', size: [1100, 720], titleOf: officeTitle, render: (w) => <Office win={w} kind="xlsx" /> },
  newslides: { title: 'New presentation', dock: 'New Presentation', blurb: 'A blank PowerPoint presentation in Seafile', size: [1100, 720], titleOf: officeTitle, render: (w) => <Office win={w} kind="pptx" /> },
  viewer: { title: 'Viewer', dock: 'Viewer', blurb: 'Open text files and images', size: [720, 560], render: (w) => <Viewer win={w} /> },
  notes: { title: 'Sticky note', dock: 'Note', blurb: 'Headlines on a sticky note', size: [310, 340], chrome: 'note', render: () => <Notes /> },
  keys: { title: 'Shortcuts', dock: 'Shortcuts', blurb: 'Every keyboard and mouse shortcut', size: [310, 320], chrome: 'note', render: (w) => <KeysNote win={w} /> },
  projects: { title: 'Projects', dock: 'Projects', blurb: 'Things I built and contribute to', size: [880, 580], render: (w) => <Projects win={w} /> },
  recents: { title: 'Activity', dock: 'Activity', blurb: 'Live activity and contribution graph', size: [780, 680], render: () => <Recents /> },
  cv: { title: 'cv.md — Viewer', dock: 'CV', blurb: 'The printable version of me', size: [760, 680], render: () => <Cv /> },
  contact: { title: 'New message', dock: 'Contact', blurb: 'Get in touch', size: [560, 500], render: () => <Contact /> },
  games: { title: 'Games', dock: 'Games', blurb: 'Tetris, Pac-Man, Snake, Minesweeper, Pool, Gladiator, Empires At War, Breakout', size: [720, 640], titleOf: (w) => gameInfo(w.props.game)?.name ?? 'Games', sizeOf: (p) => gameInfo(p.game)?.size, render: (w) => <Games win={w} />, menu: gamesMenu, ownsModifierDrag: true },
  calendar: { title: 'Calendar', dock: 'Calendar', blurb: 'Your Google and CalDAV calendars: plan, move and invite', size: [1000, 660], render: (w) => <CalendarApp win={w} />, menu: settingsMenu('Calendar', 'calendar') },
  mail: { title: 'Mail', dock: 'Mail', blurb: 'Your Fastmail (JMAP) mail: read, search, write and send', size: [1100, 680], render: (w) => <Mail win={w} />, menu: mailMenu },
  contacts: { title: 'Contacts', dock: 'Contacts', blurb: 'Your people: on this site, Fastmail, iCloud and other CardDAV', size: [920, 620], render: (w) => <ContactsApp win={w} />, menu: settingsMenu('Contacts', 'contacts') },
  tasks: { title: 'Tasks', dock: 'Tasks', blurb: 'Reminders and to-dos: your CalDAV lists, or lists on this site', size: [880, 600], render: (w) => <TasksApp win={w} /> },
  agents: { title: 'Agents', dock: 'Agents', blurb: 'Research assistant: quick answers or deep research, with memory', size: [920, 640], render: (w) => <Agents win={w} /> },
  artifacts: {
    title: 'Artifacts',
    dock: 'Artifacts',
    blurb: 'Small web projects you or an agent make, run in a sandbox',
    size: [1100, 740],
    // A run from Xed names the version on show (written back by the window as `shown`).
    titleOf: (w) => {
      const title = installedLauncher(getLaunchers(), w.props.installed)?.label ?? w.props.title
      return w.props.installed && title ? (w.props.run && w.props.shown ? `${title} · v${w.props.shown}` : title) : undefined
    },
    render: (w) => <Artifacts win={w} />,
    // An installed artifact's window (one per artifact): its menu opens it in the Artifacts app itself, to edit or share.
    menu: (w, wm) => (w.props.installed ? [{ label: 'Open in Artifacts', onSelect: () => wm.open('artifacts', { artifact: w.props.installed!, t: String(Date.now()) }) }] : []),
  },
  imagestudio: { title: 'Image Studio', dock: 'Image Studio', blurb: 'Generate pictures by hand with your own ComfyUI', size: [1180, 760], render: (w) => <ImageStudioApp win={w} />, menu: settingsMenu('Image Studio', 'studio') },
  videostudio: { title: 'Video Studio', dock: 'Video Studio', blurb: 'Turn a picture into a video clip on a timeline, with your own ComfyUI', size: [1240, 800], render: (w) => <VideoStudio win={w} />, menu: settingsMenu('Video Studio', 'studio') },
  notebook: { title: 'Notebook', dock: 'Notebook', blurb: 'Your notes, in Markdown, on any device', size: [860, 560], render: (w) => <Notebook win={w} />, menu: settingsMenu('Notebook', 'notebook') },
  // A desktop widget (props.kind, props.id): a sticky note, the weather... See src/widgets.
  widget: { title: 'Widget', dock: 'Widget', blurb: 'Notes, weather and more on the desktop', size: [280, 260], chrome: 'note', render: (w) => <WidgetHost win={w} /> },
  mcserver: { title: 'Minecraft server', dock: 'Minecraft', blurb: 'Who is on, uptime and who played most', size: [760, 660], render: (w) => <McServer win={w} /> },
  // Opened from Settings → Code hosts; not listed anywhere else.
  linkforge: { title: 'Link a code host', dock: 'Link a code host', blurb: 'Link a Gitea or Forgejo instance', size: [520, 470], render: (w) => <LinkForge win={w} /> },
  settings: { title: 'Settings', dock: 'Settings', blurb: 'Appearance, dock, launchers, code hosts, apps and more', size: [860, 620], render: (w) => <Settings win={w} /> },
  photos: { title: 'Photos', dock: 'Photos', blurb: 'Your Seafile and Immich photos by the day they were taken', size: [1000, 680], render: (w) => <Photos win={w} /> },
  changelog: { title: 'Changelog', dock: 'Changelog', blurb: 'What changed in each MvL OS release', size: [720, 640], render: () => <Changelog /> },
  about: { title: 'About', dock: 'About', blurb: 'This build, and what the browser says about the machine it is on', size: [720, 640], render: () => <About /> },
  weather: { title: 'Weather', dock: 'Weather', blurb: 'Hourly and 10-day forecast, for where you are or any city', size: [1080, 760], render: (w) => <Weather win={w} />, menu: settingsMenu('Weather', 'weather') },
  git: { title: 'Git', dock: 'Git', blurb: 'Your repositories: pull requests, issues, commits and diffs', size: [1040, 680], render: (w) => <Git win={w} /> },
  // Listed only for an account with a bank linked (src/os/account.ts appForAccount). Its window title never says what is in it.
  bank: { title: 'Bank', dock: 'Bank', blurb: 'Your own bank accounts, read only', size: [960, 660], render: (w) => <BankApp win={w} /> },
  // Never rendered: the window manager opens Trash as a view in Files. Kept for the dock icon and name.
  trash: { title: 'Trash', dock: 'Trash', blurb: 'Trashed desktop items, in Files', size: [940, 600], render: () => null },
}

