// mennovanleeuwen.nl/app/<id> is one artifact on a page of its own (src/appPage.tsx): the sandboxed
// frame edge to edge, with its saved data, and installable under the artifact's name and icon. Its
// document is app.html (server/index.ts), and sign-in may come back to it (server/auth.ts backTo).

const match = typeof location !== 'undefined' ? /^\/app\/([0-9a-f]{16})\/?$/.exec(location.pathname) : null

/** The artifact this page is for, or null when this isn't such a page. */
export const appPageId = (): string | null => match?.[1] ?? null
