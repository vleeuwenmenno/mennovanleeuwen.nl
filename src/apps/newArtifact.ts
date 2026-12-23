import { ARTIFACT_LIMITS, type ArtifactDetail } from '../data/artifacts'
import { createArtifact } from '../data/artifactsClient'
import { askText, tell } from '../os/Dialogs'

// Making an artifact by hand: New in the Artifacts app and "New artifact…" in Xed.

/** What a new artifact starts with: one page to change in the editor or with an agent. */
const STARTER = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>New artifact</title>
<style>
  body { font: 16px system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; }
</style>
</head>
<body>
<h1>Hello!</h1>
<script>
  document.querySelector('h1').addEventListener('click', (e) => (e.target.textContent += '!'))
</script>
</body>
</html>
`

/**
 * Asks for a title and makes the artifact with the starter page. Null when cancelled, or when it
 * could not be made (a dialog has said why). `onCreate` hears the title as the request goes out.
 */
export async function newArtifact(onCreate?: (title: string) => void): Promise<ArtifactDetail | null> {
  const title = await askText({ title: 'New artifact', label: 'Title', confirm: 'Create', validate: (t) => (!t.trim() ? 'Type a title.' : t.length > ARTIFACT_LIMITS.titleChars ? `Use at most ${ARTIFACT_LIMITS.titleChars} characters.` : null) })
  if (title === null) return null
  onCreate?.(title)
  try {
    return await createArtifact({ title, files: [{ path: 'index.html', text: STARTER }] })
  } catch (e) {
    await tell({ title: 'Could not create', body: e instanceof Error ? e.message : 'Something went wrong' })
    return null
  }
}
