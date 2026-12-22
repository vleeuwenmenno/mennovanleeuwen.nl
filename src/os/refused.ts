// Apart from Shell.tsx, so a page that is not the desktop (a game's own, the Agents page) can say
// these without loading the desktop.
/** Sign-ins the server turned away (server/auth.ts finishLogin), shown as a dialog (here, and on a game's direct link: Play.tsx). */
export const REFUSED: Record<string, (reason: string | null) => { title: string; body: string }> = {
  full: () => ({ title: "We're full", body: 'MvL OS has room for a limited number of accounts, and they are all taken. No account was made. Try again later; you can keep using this desktop as a guest.' }),
  closed: () => ({ title: 'Sign-up is closed', body: 'New accounts are not being made right now. No account was made; you can keep using this desktop as a guest.' }),
  'link-taken': () => ({ title: 'Already in use', body: 'That account already signs in to another MvL OS account, so it was not linked. Accounts are never merged: sign in with it to use that account, or delete that account first.' }),
  'link-exists': () => ({ title: 'Already linked', body: 'This account already has a different one of those linked. Remove it in Settings → Account first.' }),
  banned: (reason) => ({ title: 'This account is blocked', body: reason ? `The admin blocked this account: ${reason.slice(0, 200)}` : 'The admin blocked this account from signing in.' }),
}
