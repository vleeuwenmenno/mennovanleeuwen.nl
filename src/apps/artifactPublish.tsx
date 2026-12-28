import type { ArtifactDetail, ArtifactShare, ArtifactSummary } from '../data/artifacts'
import { getArtifact, hideShares, listShares } from '../data/artifactsClient'
import { loadArtifactList } from '../data/artifactfs'
import { ask, choose, tell } from '../os/Dialogs'
import { notify } from '../os/notify'
import { openArtifactShares, shareLink, shareShows, shareUntil } from './ArtifactShare'
import './Artifacts.css'

// Publishing from an artifact's menu (artifactMenu.tsx): copying a public link, hiding all of them and
// bringing them back. Making one, and choosing what it shows, is the share dialog's (ArtifactShare.tsx).

type Changed = ((next: ArtifactDetail) => void) | undefined

/** The badges and menus elsewhere follow. */
async function changed(id: string, onDetail: Changed) {
  void loadArtifactList(true).catch(() => {})
  onDetail?.(await getArtifact(id))
}

const NONE = 'There is no public link any more'

/** Puts the text on the clipboard once it is there; asked for at once, or Safari no longer counts it as the user's click. */
async function copy(text: Promise<string>): Promise<boolean> {
  const plainly = () => text.then((t) => navigator.clipboard.writeText(t)).then(() => true, () => false)
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return plainly()
  return navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]).then(() => true, plainly)
}
const copied = (s: ArtifactShare) => notify({ title: 'Link copied', body: `${shareShows(s)} · ${shareUntil(s)}` })
/** Where nothing may write to the clipboard: the address, to copy by hand. */
const byHand = (link: string) => tell({ title: 'Share link', body: <input className="dlg-input" data-autofocus="" value={link} readOnly onFocus={(e) => e.currentTarget.select()} aria-label="Share link" spellCheck={false} /> })

export async function copyShareLink(d: ArtifactSummary) {
  const loading = listShares(d.id).then((r) => r.shares.filter((s) => !s.hidden))
  if (d.links.live === 1) {
    const only = loading.then((live) => {
      if (live.length !== 1) throw new Error(NONE)
      return shareLink(live[0])
    })
    if (await copy(only)) return copied((await loading)[0])
  }
  const live = await loading
  if (!live.length) throw new Error(NONE)
  if (live.length === 1) {
    const link = shareLink(live[0])
    return (await copy(Promise.resolve(link))) ? copied(live[0]) : void (await byHand(link))
  }
  const done = new AbortController()
  const pick = async (s: ArtifactShare) => {
    const ok = await copy(Promise.resolve(shareLink(s)))
    done.abort()
    if (ok) copied(s)
    else await byHand(shareLink(s))
  }
  await choose(
    {
      title: 'Copy which link?',
      body: (
        <div className="art-share art-pick">
          {live.map((s) => (
            <button key={s.token} type="button" onClick={() => void pick(s)}>
              <strong>{shareShows(s)}</strong>
              <small>
                {shareUntil(s)} · …{s.token.slice(-6)}
              </small>
            </button>
          ))}
        </div>
      ),
      buttons: [{ id: 'cancel', label: 'Cancel' }],
    },
    done.signal,
  )
}

export async function unpublish(d: ArtifactSummary, onDetail: Changed) {
  const { shares } = await hideShares(d.id, true)
  await changed(d.id, onDetail)
  const n = shares.filter((s) => s.hidden).length
  notify({ title: 'Unpublished', body: `Visitors of “${d.title}” now get Not found. ${n === 1 ? 'The link is' : `The ${n} links are`} kept: Publish brings ${n === 1 ? 'it' : 'them'} back.` })
}

/** What showing links that follow the versions means, said before it happens. */
export const followWarning = (git?: string) => `Every new version becomes public at once, also one an agent makes${git ? `, and every commit on ${git}, by whoever made it` : ''}.`

export async function publish(d: ArtifactSummary, v: number, onDetail: Changed) {
  const hidden = (await listShares(d.id)).shares.filter((s) => s.hidden)
  // Never a link of its own making: what it shows, and for how long, is the user's to pick.
  if (!hidden.length) return openArtifactShares(d, v, onDetail)
  if (hidden.some((s) => s.kind !== 'version')) {
    const yes = await ask({
      title: hidden.length === 1 ? 'Show the public link again?' : `Show ${hidden.length} public links again?`,
      body: (
        <>
          <ul className="art-git-files">
            {hidden.map((s) => (
              <li key={s.token}>
                <span>
                  {shareShows(s)} · {shareUntil(s)}
                </span>
              </li>
            ))}
          </ul>
          <p>{followWarning(d.git)}</p>
        </>
      ),
      confirm: 'Publish',
    })
    if (!yes) return
  }
  const { shares } = await hideShares(d.id, false)
  await changed(d.id, onDetail)
  const live = shares.filter((s) => !s.hidden).length
  notify({ title: 'Published', body: `${live === 1 ? 'The link of' : `${live} links of`} “${d.title}” ${live === 1 ? 'works' : 'work'} again, at the same address.` })
}
