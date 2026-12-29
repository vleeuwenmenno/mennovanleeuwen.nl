import { bindCarddavRequest } from './carddav.ts'
import { saveImageMask, imageMask, discardImageMask, maskSource } from './agentImageMasks.ts'
import { searchPastThreads, setThreadBank } from './agents.ts'
import { handleAssistantApi } from './agentAssistant.ts'
import { handleCallApi } from './agentCall.ts'
import { pageQuery } from './agentWindows.ts'
import { handleCheckinApi, noteZone } from './agentCheckin.ts'
import { saveSkillConfig, skillConfig } from './agentSkills.ts'
import { handleImageProfileApi } from './agentImageProfiles.ts'
import { handleImageApi } from './agentImages.ts'
import { handleFoundImageApi } from './findImage.ts'
import { handleImageObservationsApi } from './agentImageObservations.ts'
import { handleLoraPreviewApi } from './agentLoraPreview.ts'
import { handleModelIntelApi } from './agentModelIntel.ts'
import { handleStudioApi } from './agentImageStudio.ts'
import { handleVideoApi } from './agentVideo.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { forgejoActivity } from './activity.ts'
import { handleWebSearchApi } from './websearch.ts'
import { fxRates } from './fx.ts'
import { privateRequestActive, runPrivateRequest } from './privateRequest.ts'
import { servePreview } from './imagePreview.ts'
import { clearUserLimits, limitDefaults, setLimitDefaults, setUserLimits } from './limits.ts'
import { storageReport } from './quota.ts'
import { assertSeafileLink, bindSeafileRequest, withSeafileLink } from './seafile.ts'
import { handleOpenAIApi } from './agentOpenAI.ts'
import { claudeSource, handleClaudeApi } from './agentClaude.ts'
import { handleSpendApi, hasIncluded } from './agentSpend.ts'
import { customOpenAICount, handleCustomOpenAIApi } from './agentCustomOpenAI.ts'
import { finishPluginOAuth, handlePluginsApi, serveClientMetadata } from './agentPlugins.ts'
import { handleTranscribeApi } from './agentTranscribe.ts'
import { handleDictationTermsApi } from './dictationTerms.ts'
import { setSttAdmin, sttAdminView, testStt } from './stt.ts'
import { handleAgentTasksApi } from './agentTasks.ts'
import { handleArtifactsApi } from './artifactApi.ts'
import { chatProviderReady } from './agentChatGPT.ts'
import { addMemory, allowSite, listSites, removeSite, agentsPrompt, messagePicture, messagePictureSource, messagePagePicture, messagePagePictureSource, gptPreview, answer, approve, retryTurn, rewind, branchThread, generateAnother, upscaleImage, inpaintImage, enqueue, override, editQueued, removeQueued, moveQueued, sendQueued, automaticModels, clientResult, claimClientCall, mentionTools, skillInfo, skillsInstall, skillsList, skillsRemove, createProject, deleteProject, followThread, listProjects, orderProjects, renameProject, updateMemory, contextOf, roomAhead, threadStats, createThread, listQuick, clearQuick, suggestTitle, regenerateTitle, deleteMemory, deleteThread, getMessage, getThread, getMailReads, revokeMailReads, revokePluginGrantInThread, setMailReads, listMemories, listThreads, allModels, ollamaSource, removeOllamaKey, ollamaPlan, runTurn, setOllamaKey, testOllamaKey, stopThread, updateThread, listSubagents, messageSubagentAsUser, startSubagentAsUser, dismissSubagents, stopSubagentAsUser, watchSubagents } from './agents.ts'
import { adminStats, adminUser, banUser, listUsers, removeUser, setArtifactViewer, setPythonRunner, signOutUser, unbanUser, updateSettings } from './admin.ts'
import { browserHealth } from './agentArtifactView.ts'
import { pythonAllowed, runnerHealth } from './agentPython.ts'
import { accountMismatch, bindResponse, requireStillSignedIn, chooseRepoScope, authEnabled, currentUser, finishLogin, identitiesOf, signInProviders, startGithubLink, logout, registration, requireAdmin, requireUser, sessionKey, startLogin, uidCookieFix } from './auth.ts'
import { addForge, listForges, removeForge } from './forges.ts'
import { githubCommits } from './github.ts'
import { handleGitApi } from './git.ts'
import { bindCaldavRequest, addCaldav, clearCaldavCache, listCaldav, removeCaldav } from './caldav.ts'
import { allCalendars, allEvents, createEvent, deleteEvent, knownUids, updateEvent } from './calendars.ts'
import { findLinked, noteLinkApi } from './noteLinks.ts'
import { handleContactsApi } from './contacts.ts'
import { handleTasksApi } from './tasks.ts'
import { handlePimApi } from './pim.ts'
import { empiresAway } from './empires.ts'
import { bindGoogleRequest, disconnectGoogle, finishGoogle, googleAccount, googleEnabled, MAX_RANGE_DAYS, startGoogle } from './google.ts'
import { inbox } from './inbox.ts'
import { linkPreview } from './preview.ts'
import { cleanTrash, history, quota, setHistory, shareLink, createFile, fileLink, rangeRead, restore, streamFile, thumbnail, trash, trashDir, uploadedBytes, libraries, removeItems, rename, transfer, linkSeafile, listDir, lock, mkdir, unlock, unlocked, removeOffice, seafileInfo, setOffice, unlinkSeafile } from './seafile.ts'
import { officeCallback, officeCheck, officeConfig } from './office.ts'
import { handlePhotosApi } from './photos.ts'
import { archiveFile, cancelExtract, extractStatus, listArchive, startExtract } from './unzip.ts'
import { removeUpdownKey, setUpdownKey, updownChecks, updownSource } from './updown.ts'
import { cachePurge, HttpError, json, mergeHeaders, readJson, redirect, sameOrigin, SECURITY, UNTRUSTED } from './http.ts'
import { pushPublicKey, pushToUser, subscribe, unsubscribe } from './webpush.ts'
import { changeEntries, listEntries, noticeFromPage, openStream, presence } from './notifier.ts'
import { minecraftAdmin, minecraftOverview, minecraftStatus, rconConfigured } from './minecraft.ts'
import { search, clearSearchCache, orgAccess } from './search.ts'
import { suggest } from './suggest.ts'
import { readState, writeState } from './state.ts'
import { deleteUser, unlinkIdentity } from './users.ts'
import { finishGoogleSignIn, startGoogleLink, startGoogleSignIn } from './googleSignIn.ts'
import { appLoginInfo, redeemAppLogin, redeemNativeGoogle, startAppLogin, startNativeGoogle } from './appLogin.ts'
import { createShare, deleteShare, isShareToken, listShares, serveShare } from './shares.ts'
import { handleMailApi } from './jmap.ts'
import { bankLinked, finishConnect, handleBankApi } from './bank.ts'
import { photosLinked } from './agentPhotos.ts'

// Every /api route, shared by the production server (server/index.ts) and Vite's dev and
// preview servers (vite.config.ts), plus the one page outside /api the server renders itself:
// an Agents shared link (/s/<token>, server/shares.ts). Resolves true when it answered the request.

export async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  let url: URL
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    return false // not a path: server/index.ts answers 400
  }
  const path = url.pathname
  if (path.startsWith('/s/')) return serveShare(req, res, path)
  // The Agents plugins' OAuth client identity (a Client ID Metadata Document, server/agentPlugins.ts).
  if (path === '/oauth/mcp-client.json' && (req.method === 'GET' || req.method === 'HEAD')) return serveClientMetadata(req, res), true
  if (!path.startsWith('/api/')) return false
  const method = req.method ?? 'GET'
  const head = method === 'HEAD'
  const read = method === 'GET' || head

  try {
    // Public, read-only endpoints.
    if (read && (path === '/api/minecraft' || path === '/api/activity')) {
      const body = JSON.stringify(path === '/api/minecraft' ? await minecraftStatus() : { items: await forgejoActivity() })
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY }).end(head ? undefined : body)
      return true
    }
    if (read && path === '/api/minecraft/overview') {
      json(res, 200, await minecraftOverview(url.searchParams.get('range')))
      return true
    }
    if (read && path === '/api/suggest') {
      json(res, 200, { suggestions: await suggest(url.searchParams.get('engine') ?? '', url.searchParams.get('q') ?? '') })
      return true
    }
    // Exchange rates, shared by everyone, guests too (server/fx.ts).
    if (read && path === '/api/fx') {
      const fx = await fxRates()
      if (!fx) return json(res, 503, { error: 'Exchange rates are unavailable right now' }), true
      const body = JSON.stringify({ ...fx.rates, stale: fx.stale })
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${fx.maxAge}`, ...SECURITY }).end(head ? undefined : body)
      return true
    }
    if (read && path === '/api/version') {
      json(res, 200, { version: process.env.APP_VERSION || 'dev', commit: process.env.APP_COMMIT || null })
      return true
    }
    if (read && path.startsWith('/api/git/')) {
      const r = await githubCommits(path.slice('/api/git/'.length) + url.search)
      res.writeHead(r.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY }).end(head ? undefined : r.body)
      return true
    }

    // Sign-in.
    if (read && path === '/api/auth/github/login') return startLogin(req, res, url), true
    if (read && path === '/api/auth/github/callback') return await finishLogin(req, res, url), true
    if (read && path === '/api/auth/google/login') return startGoogleSignIn(req, res, url), true
    // Signing in from the Android app's cloud desktop (server/appLogin.ts): the redeem is
    // authenticated by its one-time code and PKCE verifier, sent by the app in a way no web page can.
    if (read && path === '/api/auth/app') return appLoginInfo(res), true
    if (read && path === '/api/auth/app/start') return startAppLogin(req, res, url), true
    if (method === 'POST' && path === '/api/auth/app/redeem') return await redeemAppLogin(req, res), true
    if (method === 'POST' && path === '/api/auth/app/google/start') return await startNativeGoogle(req, res), true
    if (method === 'POST' && path === '/api/auth/app/google/redeem') return await redeemNativeGoogle(req, res), true
    if (read && path === '/api/auth/google/callback') return await finishGoogleSignIn(req, res, url), true
    if (read && path === '/api/me') {
      const user = currentUser(req)
      const fix = uidCookieFix(req, user)
      json(res, 200, {
        authEnabled: authEnabled(),
        // Whether a new account could sign up now (the sign-in button says so before GitHub does).
        registration: authEnabled() ? (({ open, full }) => ({ open, full }))(registration()) : null,
        // Which sign-ins this server offers (GitHub, Google), and which the account has linked.
        signIn: signInProviders(),
        user: user && { id: user.id, login: user.login, name: user.name, avatar: user.avatar, admin: user.admin, githubScopes: user.githubScopes, github: user.githubId !== null, identities: identitiesOf(user), python: pythonAllowed(user) },
        forges: user ? listForges(user) : [],
        googleEnabled: googleEnabled(),
        google: user ? googleAccount(user) : null,
        caldav: user ? listCaldav(user) : [],
        integrations: { updown: user ? updownSource(user) : null, ollama: user ? ollamaSource(user) : null, openai: user ? chatProviderReady(user, 'chatgpt') || chatProviderReady(user, 'openai') : false, chatgpt: !!user && chatProviderReady(user, 'chatgpt'), openaiKey: !!user && chatProviderReady(user, 'openai'), claude: user ? claudeSource(user) : null, claudeCredit: !!user && hasIncluded(user), customOpenAI: user ? customOpenAICount(user) : 0, bank: user ? bankLinked(user) : false, immich: user ? photosLinked(user) : false },
        seafile: user ? seafileInfo(user) : null,
      }, mergeHeaders(fix.length ? { 'Set-Cookie': fix } : {}, cachePurge(req)))
      return true
    }

    // Google Calendar, attached to the signed-in user (server/google.ts).
    if (read && path === '/api/google/connect') {
      if (!currentUser(req)) return redirect(res, '/?google=signin'), true
      return startGoogle(req, res), true
    }
    if (read && path === '/api/google/callback') return await finishGoogle(req, res, url, currentUser(req)), true
    // Back from a bank's own page, by way of Enable Banking (server/bank.ts): checked against its single-use state, this account and this session.
    if (method === 'GET' && path === '/api/bank/callback') return await finishConnect(req, res, url), true
    // Back from an Agents plugin's (MCP server's) sign-in page: checked against its sealed state (server/agentPlugins.ts).
    if (read && path === '/api/agents/plugins/oauth/callback') return await finishPluginOAuth(req, res, url), true

    // OnlyOffice's document server saying a document was edited: not a browser, so no same-origin
    // check; its sealed ticket and OnlyOffice's signature are checked instead (server/office.ts).
    if (path === '/api/office/callback' && method === 'POST') return json(res, 200, await officeCallback(req, url.searchParams.get('t'), await readJson(req, 64 * 1024))), true

    // Everything below changes something or reads private data.
    if (!read && !sameOrigin(req)) throw new HttpError(403, 'Cross-site request')
    // A page of another account than the session's is refused (server/auth.ts accountMismatch).
    // Every change, synced state and the notification stream must say whose page they are from,
    // except: signing out, and the service worker renewing its push subscription (it has no page
    // and sends no header). Sign-in, /api/me, Google's and OnlyOffice's callbacks are answered above.
    {
      const header = req.headers['x-mvl-account']
      const stream = path === '/api/notifications/stream'
      const held = typeof header === 'string' ? header : stream ? url.searchParams.get('holds') : null
      const exempt = path === '/api/auth/logout' || (path === '/api/push/subscription' && method === 'POST')
      const required = !exempt && (!read || stream || path === '/api/state')
      const refused = accountMismatch(req, held, required)
      if (refused) return json(res, 409, { error: refused, accountChanged: true, reload: true }, { 'Set-Cookie': uidCookieFix(req, currentUser(req)) }), true
    }
    // Private by default. Public reads and OAuth/signed callbacks finish above this boundary.
    // Session lifecycle endpoints finish their own logout/removal (removing a sign-in may end every session); guest rejoin and sealed Mail
    // pictures authenticate by their own capability (inline pictures restore the sealed session).
    const independent = path === '/api/auth/logout' || (path === '/api/me' && method === 'DELETE') || (path.startsWith('/api/auth/identities/') && method === 'DELETE') || path === '/api/empires/away' || path.startsWith('/api/mail/inline/')
    if (!independent && !privateRequestActive(req)) {
      const user = requireUser(req)
      return await runPrivateRequest(req, res, user, () => {
        if (path.startsWith('/api/calendar/') || path.startsWith('/api/pim/')) {
          bindCaldavRequest(user)
          bindGoogleRequest(user)
        }
        if (path === '/api/tasks' || path.startsWith('/api/tasks/')) bindCaldavRequest(user)
        if ((path === '/api/contacts' || path.startsWith('/api/contacts/')) && !path.startsWith('/api/contacts/accounts')) bindCarddavRequest(user)
        const dispatch = () => handleApi(req, res)
        if (!path.startsWith('/api/seafile/') && !path.startsWith('/api/office/') && path !== '/api/integrations/onlyoffice') return dispatch()
        return withSeafileLink(user, () => { bindSeafileRequest(user); assertSeafileLink(user); return dispatch() })
      })
    }
    if (method === 'POST' && path === '/api/auth/logout') return logout(req, res), true
    // Settings → Code hosts: whether the next sign-in asks for private repositories (server/auth.ts).
    if (method === 'POST' && path === '/api/auth/github/scope') return chooseRepoScope(req, res, await readJson(req, 256)), true
    // Settings → Account: link another sign-in to this account (answered with where to go), or remove one (server/auth.ts, server/users.ts).
    if (method === 'POST' && path === '/api/auth/github/link') return startGithubLink(req, res), true
    if (method === 'POST' && path === '/api/auth/google/link') return startGoogleLink(req, res), true
    const unlink = /^\/api\/auth\/identities\/([a-z]+)$/.exec(path)
    if (unlink && method === 'DELETE') return json(res, 200, { ok: true, ...(await unlinkIdentity(requireUser(req), unlink[1])) }), true
    // Deleting your own account (Settings → Account): everything it stored goes (server/users.ts).
    if (method === 'DELETE' && path === '/api/me') {
      await deleteUser(requireUser(req).id)
      return logout(req, res), true
    }

    // Settings → Sync: the signed-in account's own storage as its quota counts it (server/quota.ts).
    // Only the session's account: there is no parameter naming whose.
    if (path === '/api/account/storage' && read) return json(res, 200, storageReport(requireUser(req)), { 'Cache-Control': 'private, no-store' }), true

    // The Minecraft server window's RCON panel, for admins only (server/minecraft.ts).
    if (path === '/api/minecraft/rcon' && read) return requireAdmin(req), json(res, 200, { configured: rconConfigured() }), true
    if (path === '/api/minecraft/rcon' && method === 'POST') return json(res, 200, await minecraftAdmin(requireAdmin(req), await readJson(req, 4096))), true

    // Settings → Users, for admins only (server/admin.ts).
    if (path === '/api/admin/stats' && read) return requireAdmin(req), json(res, 200, adminStats()), true
    if (path === '/api/admin/settings' && method === 'PUT') return requireAdmin(req), json(res, 200, updateSettings(await readJson(req, 1024))), true
    // Self-hosted speech-to-text for dictation (server/stt.ts): address, model and key.
    if (path === '/api/admin/stt' && read) return requireAdmin(req), json(res, 200, sttAdminView()), true
    if (path === '/api/admin/stt' && method === 'PUT') return requireAdmin(req), json(res, 200, setSttAdmin(await readJson(req, 4096))), true
    if (path === '/api/admin/stt/test' && method === 'POST') return requireAdmin(req), json(res, 200, await testStt()), true
    // Per-account limits (server/limits.ts): the defaults for regular accounts and for admins.
    if (path === '/api/admin/limits' && read) return requireAdmin(req), json(res, 200, { defaults: limitDefaults() }), true
    if (path === '/api/admin/limits' && method === 'PUT') return requireAdmin(req), json(res, 200, { defaults: setLimitDefaults(await readJson(req, 8192)) }), true
    if (path === '/api/admin/users' && read) return requireAdmin(req), json(res, 200, listUsers(url.searchParams.get('q'), url.searchParams.get('cursor'))), true
    // The Python runner (server/agentPython.ts): whether it answers, and who may use it.
    if (path === '/api/admin/runner' && read) return requireAdmin(req), json(res, 200, await runnerHealth()), true
    if (path === '/api/admin/browser' && read) return requireAdmin(req), json(res, 200, await browserHealth()), true
    const viewerTarget = /^\/api\/admin\/users\/(\d+)\/artifact-view$/.exec(path)
    if (viewerTarget && method === 'PUT') return requireAdmin(req), json(res, 200, setArtifactViewer(viewerTarget[1], await readJson(req, 1024))), true
    const pythonTarget = /^\/api\/admin\/users\/(\d+)\/python$/.exec(path)
    if (pythonTarget && method === 'PUT') return requireAdmin(req), json(res, 200, setPythonRunner(pythonTarget[1], await readJson(req, 1024))), true
    const adminTarget = /^\/api\/admin\/users\/(\d+)(\/ban|\/unban|\/signout|\/limits)?$/.exec(path)
    if (adminTarget) {
      const admin = requireAdmin(req)
      const [, uid, sub] = adminTarget
      if (!sub && read) return json(res, 200, adminUser(uid)), true
      // One account's overrides, on any account (admins and your own included): {limit: number | null | "default"}.
      if (sub === '/limits' && method === 'PUT') return setUserLimits(uid, await readJson(req, 8192)), json(res, 200, adminUser(uid)), true
      if (sub === '/limits' && method === 'DELETE') return clearUserLimits(uid), json(res, 200, adminUser(uid)), true
      if (!sub && method === 'DELETE') return await removeUser(admin, uid), json(res, 200, { ok: true }), true
      if (sub === '/ban' && method === 'POST') return json(res, 200, banUser(admin, uid, await readJson(req, 4096))), true
      if (sub === '/unban' && method === 'POST') return json(res, 200, unbanUser(admin, uid)), true
      if (sub === '/signout' && method === 'POST') return json(res, 200, signOutUser(admin, uid)), true
    }

    // Empires At War: whether a multiplayer battle waits for this browser's player (by its token) or
    // this account's, for the menus' "Rejoin battle" (server/empires.ts). Guests may ask too.
    if (path === '/api/empires/away' && method === 'POST') {
      const body = await readJson<{ token?: unknown }>(req, 1024)
      return json(res, 200, empiresAway(body?.token, currentUser(req)?.id ?? null)), true
    }

    if (path === '/api/state' && read) return json(res, 200, readState(requireUser(req))), true
    const stateKey = /^\/api\/state\/([^/]+)$/.exec(path)?.[1]
    if (stateKey && method === 'PUT') return json(res, 200, writeState(requireUser(req), decodeURIComponent(stateKey), await readJson(req))), true

    if (path === '/api/forges' && method === 'POST') {
      const user = requireUser(req)
      const forge = await addForge(user, await readJson(req, 16 * 1024))
      clearSearchCache(user)
      return json(res, 200, forge), true
    }
    const forgeId = /^\/api\/forges\/(\d+)$/.exec(path)?.[1]
    if (forgeId && method === 'DELETE') {
      const user = requireUser(req)
      removeForge(user, Number(forgeId))
      clearSearchCache(user)
      return json(res, 200, { ok: true }), true
    }

    if (path === '/api/google' && method === 'DELETE') return await disconnectGoogle(requireUser(req)), json(res, 200, { ok: true }), true
    if (path === '/api/caldav' && method === 'POST') return json(res, 200, await addCaldav(requireUser(req), await readJson(req, 8 * 1024), req)), true
    const caldavId = /^\/api\/caldav\/(\d+)$/.exec(path)?.[1]
    if (caldavId && method === 'DELETE') return removeCaldav(requireUser(req), Number(caldavId)), json(res, 200, { ok: true }), true
    // The Contacts app (server/contacts.ts): the address book on this site and CardDAV ones.
    if (path.startsWith('/api/contacts') && (await handleContactsApi(req, res, url, method, requireUser(req)))) return true
    if (path === '/api/calendar/calendars' && read) {
      const user = requireUser(req)
      const result = await allCalendars(user, true)
      requireStillSignedIn(req)
      const live = bindResponse(res, user.id)
      if (live?.check(true)) json(res, 200, result)
      return true
    }
    if (path === '/api/calendar/events' && read) {
      // ?from=&to= (ISO dates or times) for a range, or ?days=N from the start of today.
      const ids = url.searchParams.get('calendars')
      const q = (k: string) => url.searchParams.get(k)
      let from = new Date()
      from.setHours(0, 0, 0, 0)
      let to = new Date(from.getTime() + Math.min(14, Math.max(1, Number(q('days') ?? 3))) * 864e5)
      if (q('from') && q('to')) {
        from = new Date(q('from')!)
        to = new Date(q('to')!)
        if (isNaN(from.getTime()) || isNaN(to.getTime()) || to <= from || to.getTime() - from.getTime() > MAX_RANGE_DAYS * 864e5) throw new HttpError(400, 'Bad date range')
      }
      const user = requireUser(req)
      // The Calendar app's refresh button: past the server's cache of CalDAV calendars too.
      if (q('fresh') === '1') clearCaldavCache(user)
      const result = await allEvents(user, ids ? ids.split(',') : null, { from, to })
      requireStillSignedIn(req)
      const live = bindResponse(res, user.id)
      if (live?.check(true)) json(res, 200, result)
      return true
    }
    // The Calendar app's changes: { calendar, event } to add, { ref, event, calendar?, all? } to change, { ref, all? } to delete.
    if (path === '/api/calendar/events' && method === 'POST') return await createEvent(requireUser(req), await readJson(req, 64 * 1024)), json(res, 200, { ok: true }), true
    if (path === '/api/calendar/events' && method === 'PATCH') return await updateEvent(requireUser(req), await readJson(req, 64 * 1024)), json(res, 200, { ok: true }), true
    if (path === '/api/calendar/events' && method === 'DELETE') return await deleteEvent(requireUser(req), await readJson(req, 8 * 1024)), json(res, 200, { ok: true }), true
    // Which of the UIDs of an .ics being imported the calendar has already: { calendar, uids } answers { known }.
    if (path === '/api/calendar/known' && method === 'POST') return json(res, 200, { known: await knownUids(requireUser(req), await readJson(req, 256 * 1024)) }), true
    // Notes linked to events (server/noteLinks.ts): the event's backlink to a note, { ref | link, note, all?, unlink? }; and the event a note's link points at now, { uid, calendarId?, occurrence?, start?, fresh? }.
    if (path === '/api/calendar/note-link' && method === 'POST') return json(res, 200, await noteLinkApi(requireUser(req), await readJson(req, 16 * 1024))), true
    if (path === '/api/calendar/find' && method === 'POST') {
      const body = await readJson<{ uid?: unknown; calendarId?: unknown; occurrence?: unknown; start?: unknown; fresh?: unknown }>(req, 8 * 1024)
      const text = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 1000) : undefined)
      const uid = text(body?.uid)
      if (!uid) throw new HttpError(400, 'Which event?')
      return json(res, 200, await findLinked(requireUser(req), { uid, calendarId: text(body.calendarId), occurrence: text(body.occurrence), start: text(body.start) }, body.fresh === true)), true
    }
    // The Tasks app (server/tasks.ts): CalDAV task lists and the ones on this site.
    if ((path === '/api/tasks' || path.startsWith('/api/tasks/')) && (await handleTasksApi(req, res, url, method, requireUser(req)))) return true
    if ((path === '/api/artifacts' || path.startsWith('/api/artifacts/')) && (await handleArtifactsApi(req, res, url, method, requireUser(req)))) return true
    if (path === '/api/integrations/updown' && method === 'PUT') return await setUpdownKey(requireUser(req), await readJson(req, 4096)), json(res, 200, { ok: true }), true
    if (path === '/api/integrations/updown' && method === 'DELETE') return removeUpdownKey(requireUser(req)), json(res, 200, { ok: true }), true
    // Seafile, for the Files app (server/seafile.ts): link with { url, username, password, otp? }.
    if (path === '/api/integrations/seafile' && method === 'POST') return json(res, 200, await linkSeafile(requireUser(req), await readJson(req, 8 * 1024), req)), true
    if (path === '/api/integrations/seafile' && method === 'DELETE') return await unlinkSeafile(requireUser(req)), json(res, 200, { ok: true }), true
    if (path === '/api/integrations/onlyoffice' && method === 'PUT') return await setOffice(requireUser(req), await readJson(req, 8 * 1024)), json(res, 200, seafileInfo(requireUser(req))), true
    if (path === '/api/integrations/onlyoffice' && method === 'DELETE') return removeOffice(requireUser(req)), json(res, 200, seafileInfo(requireUser(req))), true
    if (path === '/api/office/check' && read) return json(res, 200, await officeCheck(req, requireUser(req), url.searchParams.get('repo'), url.searchParams.get('p'))), true
    if (path === '/api/office/config' && read) return json(res, 200, await officeConfig(req, requireUser(req), url.searchParams.get('repo'), url.searchParams.get('p'), { theme: url.searchParams.get('theme'), mobile: url.searchParams.has('mobile') })), true
    if (path === '/api/seafile/libraries' && read) return json(res, 200, await libraries(requireUser(req))), true
    if (path === '/api/seafile/dir' && read) return json(res, 200, await listDir(requireUser(req), url.searchParams.get('repo'), url.searchParams.get('p'))), true
    if (path === '/api/seafile/dir' && method === 'POST') return json(res, 200, await mkdir(requireUser(req), await readJson(req, 8 * 1024))), true
    if (path === '/api/seafile/file' && method === 'POST') return json(res, 200, await createFile(requireUser(req), await readJson(req, 8 * 1024))), true
    if (path === '/api/seafile/rename' && method === 'POST') return json(res, 200, await rename(requireUser(req), await readJson(req, 8 * 1024))), true
    if (path === '/api/seafile/delete' && method === 'POST') return await removeItems(requireUser(req), await readJson(req, 256 * 1024)), json(res, 200, { ok: true }), true
    if (path === '/api/seafile/transfer' && method === 'POST') return await transfer(requireUser(req), await readJson(req, 256 * 1024)), json(res, 200, { ok: true }), true
    if (path === '/api/seafile/thumb' && read) {
      const t = await thumbnail(requireUser(req), url.searchParams.get('repo'), url.searchParams.get('p'), url.searchParams.get('size'))
      res.writeHead(200, { 'Content-Type': t.type, 'Cache-Control': 'private, no-store', ...SECURITY }).end(head ? undefined : t.body)
      return true
    }
    if (path === '/api/seafile/trash' && read) {
      const q = (k: string) => url.searchParams.get(k)
      return json(res, 200, q('commit') ? await trashDir(requireUser(req), q('repo'), q('commit'), q('p')) : await trash(requireUser(req), q('repo'), q('p'), q('scan'))), true
    }
    if (path === '/api/seafile/trash/restore' && method === 'POST') return json(res, 200, await restore(requireUser(req), await readJson(req, 256 * 1024))), true
    if (path === '/api/seafile/trash/clean' && method === 'POST') return await cleanTrash(requireUser(req), await readJson(req, 4096)), json(res, 200, { ok: true }), true
    if (path === '/api/seafile/quota' && read) return json(res, 200, await quota(requireUser(req))), true
    if (path === '/api/seafile/history' && read) return json(res, 200, await history(requireUser(req), url.searchParams.get('repo'))), true
    if (path === '/api/seafile/history' && method === 'POST') return json(res, 200, await setHistory(requireUser(req), await readJson(req, 4096))), true
    if (path === '/api/seafile/share' && method === 'POST') return json(res, 200, await shareLink(requireUser(req), await readJson(req, 4096))), true
    if (path === '/api/seafile/uploaded' && read) return json(res, 200, await uploadedBytes(requireUser(req), url.searchParams.get('repo'), url.searchParams.get('parent'), url.searchParams.get('name'))), true
    // Archives in Seafile (server/unzip.ts): what one holds, one file from a tar, and unpacking
    // (start a job, ask how it goes, cancel it).
    if (path === '/api/seafile/archive' && read) return json(res, 200, await listArchive(requireUser(req), url.searchParams.get('repo'), url.searchParams.get('p'))), true
    if (path === '/api/seafile/archive/file' && read) {
      const f = await archiveFile(requireUser(req), url.searchParams.get('repo'), url.searchParams.get('p'), url.searchParams.get('entry'))
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(f.size),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        'Cache-Control': 'private, no-store',
        ...SECURITY,
      })
      if (head) return f.body.destroy(), res.end(), true
      f.body.on('error', () => res.destroy())
      res.on('close', () => f.body.destroy())
      f.body.pipe(res)
      return true
    }
    if (path === '/api/seafile/extract' && method === 'POST') return json(res, 200, await startExtract(requireUser(req), await readJson(req, 4 * 1024 * 1024))), true
    if (path === '/api/seafile/extract' && read) return json(res, 200, extractStatus(requireUser(req), url.searchParams.get('id'), url.searchParams.get('since'))), true
    if (path === '/api/seafile/extract' && method === 'DELETE') return cancelExtract(requireUser(req), url.searchParams.get('id')), json(res, 200, { ok: true }), true
    // Byte ranges of a file, for the ZIP viewer (Seafile's file server sends no CORS headers on 206).
    if (path === '/api/seafile/raw' && read) {
      const range = req.headers.range
      const r = await rangeRead(requireUser(req), url.searchParams.get('repo'), url.searchParams.get('p'), typeof range === 'string' ? range : undefined)
      res.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Content-Range': r.contentRange, 'Content-Length': String(r.body.length), 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', ...SECURITY, ...UNTRUSTED }).end(head ? undefined : r.body)
      return true
    }
    // A whole file, piped with whatever range the browser asks for (the music and video players).
    if (path === '/api/seafile/stream' && read) {
      const range = req.headers.range
      // Scrubbing cancels range requests all the time: the request to Seafile goes with each one.
      const gone = new AbortController()
      res.on('close', () => gone.abort())
      const r = await streamFile(requireUser(req), url.searchParams.get('repo'), url.searchParams.get('p'), typeof range === 'string' ? range : undefined, gone.signal)
      if (r.status === 416) return res.writeHead(416, { ...(r.contentRange ? { 'Content-Range': r.contentRange } : {}), 'Cache-Control': 'no-store', ...SECURITY }).end(), true
      // Only media types pass: an HTML or SVG file served from this origin would run as the site.
      const headers: Record<string, string> = { 'Content-Type': /^(audio|video)\//i.test(r.type) ? r.type : 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', ...SECURITY, ...UNTRUSTED }
      if (r.length) headers['Content-Length'] = r.length
      if (r.contentRange) headers['Content-Range'] = r.contentRange
      res.writeHead(r.status, headers)
      if (head || !r.body) {
        await r.body?.cancel().catch(() => {})
        res.end()
        return true
      }
      const body = Readable.fromWeb(r.body as import('node:stream/web').ReadableStream)
      res.on('close', () => body.destroy())
      body.on('error', () => res.destroy())
      body.pipe(res)
      return true
    }
    if (path === '/api/seafile/link' && read) return json(res, 200, await fileLink(requireUser(req), url.searchParams.get('repo'), url.searchParams.get('p'), url.searchParams.get('op'))), true
    if (path === '/api/seafile/unlock' && method === 'POST') return json(res, 200, await unlock(requireUser(req), await readJson(req, 8 * 1024))), true
    if (path === '/api/seafile/unlock' && read) return json(res, 200, unlocked(requireUser(req))), true
    if (path === '/api/seafile/lock' && method === 'POST') return lock(requireUser(req), (await readJson<{ repo?: string }>(req, 1024)).repo), json(res, 200, { ok: true }), true
    // Bank accounts, read only (server/bank.ts): the application, connecting, the accounts and what is cached of them.
    if ((path === '/api/bank' || path.startsWith('/api/bank/')) && (await handleBankApi(req, res, url, method, requireUser(req)))) return true
    if (path === '/api/updown' && read) return json(res, 200, await updownChecks(requireUser(req))), true
    // The Photos app (server/photos.ts): its Seafile index and Immich, and linking Immich.
    if ((path.startsWith('/api/photos/') || path === '/api/integrations/immich') && (await handlePhotosApi(req, res, url, method))) return true

    // The Agents app (server/agents.ts): Ollama Cloud's key, threads, a turn (streamed) and memory.
    if (path === '/api/integrations/ollama' && method === 'PUT') return await setOllamaKey(requireUser(req), await readJson(req, 4096)), json(res, 200, { ok: true }), true
    if (path === '/api/integrations/ollama/test' && method === 'POST') return json(res, 200, await testOllamaKey(requireUser(req))), true
    if (path === '/api/integrations/ollama' && method === 'DELETE') return removeOllamaKey(requireUser(req)), json(res, 200, { ok: true }), true
    if (path.startsWith('/api/integrations/claude') && (await handleClaudeApi(req, res, path, method, requireUser(req)))) return true
    // What the paid models cost this account, and the balance it entered (server/agentSpend.ts).
    if (path === '/api/agents/spend/ollama' && method === 'GET') return json(res, 200, await ollamaPlan(requireUser(req))), true
    if (path.startsWith('/api/agents/spend') && (await handleSpendApi(req, res, path, method, requireUser(req)))) return true
    if (path === '/api/agents/defaults' && read) return json(res, 200, await automaticModels(requireUser(req))), true
    if (path === '/api/agents/models' && read) return json(res, 200, await allModels(requireUser(req))), true
    if (path === '/api/agents/threads/search' && method === 'POST') return json(res, 200, searchPastThreads(requireUser(req), await readJson(req, 2048))), true
    if (path === '/api/agents/threads' && read) return json(res, 200, listThreads(requireUser(req), url.searchParams.get('archived') === '1')), true
    if (path.startsWith('/api/agents/assistant') && (await handleAssistantApi(req, res, path, method, requireUser(req)))) return true
    if (path.startsWith('/api/agents/checkin') && (await handleCheckinApi(req, res, path, method, requireUser(req)))) return true
    if (path === '/api/agents/quick' && read) return json(res, 200, listQuick(requireUser(req))), true
    if (path === '/api/agents/quick' && method === 'DELETE') return clearQuick(requireUser(req)), json(res, 200, { ok: true }), true
    if (path === '/api/agents/threads' && method === 'POST') return json(res, 200, await createThread(requireUser(req), await readJson(req, 4096))), true
    // A picture sent with one of your messages: the thumbnails and the full view in the app. Never
    // stored by the browser: a stored copy could be replayed after the account switches.
    // Its small preview, made in memory (server/imagePreview.ts); the original stays as below.
    const agentPicturePreview = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/messages\/(\d{1,15})\/attachments\/(\d{1,2})\/preview\/(\d{1,4})$/.exec(path)
    if (agentPicturePreview && read) {
      const user = requireUser(req)
      return await servePreview(res, user, head, messagePictureSource(user, agentPicturePreview[1], agentPicturePreview[2], agentPicturePreview[3]), Number(agentPicturePreview[4])), true
    }
    // A page picture of a PDF sent with one of your messages (server/agentPdf.ts), and its preview.
    const pagePreview = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/messages\/(\d{1,15})\/attachments\/(\d{1,2})\/pages\/(\d{1,5})\/preview\/(\d{1,4})$/.exec(path)
    if (pagePreview && read) {
      const user = requireUser(req)
      return await servePreview(res, user, head, messagePagePictureSource(user, pagePreview[1], pagePreview[2], pagePreview[3], pagePreview[4]), Number(pagePreview[5])), true
    }
    const pagePicture = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/messages\/(\d{1,15})\/attachments\/(\d{1,2})\/pages\/(\d{1,5})$/.exec(path)
    if (pagePicture && read) {
      const p = messagePagePicture(requireUser(req), pagePicture[1], pagePicture[2], pagePicture[3], pagePicture[4])
      res.writeHead(200, { 'Content-Type': p.type, 'Content-Length': String(p.body.length), 'Cache-Control': 'private, no-store', ...SECURITY, ...UNTRUSTED }).end(head ? undefined : p.body)
      return true
    }
    const agentPicture = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/messages\/(\d{1,15})\/attachments\/(\d{1,2})$/.exec(path)
    if (agentPicture && read) {
      const p = messagePicture(requireUser(req), agentPicture[1], agentPicture[2], agentPicture[3])
      res.writeHead(200, { 'Content-Type': p.type, 'Content-Length': String(p.body.length), 'Cache-Control': 'private, no-store', ...SECURITY, ...UNTRUSTED }).end(head ? undefined : p.body)
      return true
    }
    // The latest rough preview of a gpt_image picture being drawn (gone once it is done).
    const drawingPreview = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/gpt-preview\/([0-9a-f-]{36})$/.exec(path)
    if (drawingPreview && read) {
      const p = gptPreview(requireUser(req), drawingPreview[1], drawingPreview[2])
      res.writeHead(200, { 'Content-Type': p.mime, 'Content-Length': String(p.bytes.length), 'Cache-Control': 'private, no-store', ...SECURITY, ...UNTRUSTED }).end(head ? undefined : p.bytes)
      return true
    }
    const maskUpload = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/image-masks$/.exec(path)
    if (maskUpload && method === 'POST') return json(res, 200, saveImageMask(requireUser(req), maskUpload[1], await readJson(req, 12 * 1024 * 1024))), true
    // A mask's source picture by the mask ID, resolved now (also through surviving branch copies).
    const maskSourceView = /^\/api\/agents\/image-masks\/([0-9a-f-]{36})\/source$/.exec(path)
    if (maskSourceView && read) {
      const source = maskSource(requireUser(req), maskSourceView[1])
      // no-store: after a sign-out or account switch a shared browser must not show it from cache.
      res.writeHead(200, { 'Content-Type': source.mime, 'Content-Length': String(source.bytes.length), 'Cache-Control': 'private, no-store', ...SECURITY, ...UNTRUSTED }).end(head ? undefined : source.bytes)
      return true
    }
    const maskView = /^\/api\/agents\/image-masks\/([0-9a-f-]{36})$/.exec(path)
    if (maskView && method === 'DELETE') { discardImageMask(requireUser(req), maskView[1]); return json(res, 200, { deleted: true }), true }
    if (maskView && read) {
      const mask = imageMask(requireUser(req), maskView[1], undefined, true)
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(mask.bytes.length), 'Cache-Control': 'private, no-store', ...SECURITY, ...UNTRUSTED }).end(head ? undefined : mask.bytes)
      return true
    }
    const inpaint = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/inpaint$/.exec(path)
    if (inpaint && method === 'POST') return await inpaintImage(res, requireUser(req), inpaint[1], await readJson(req, 32 * 1024)), true
    const upscale = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/(upscale|refine)$/.exec(path)
    if (upscale && method === 'POST') {
      const input = await readJson<Record<string, unknown>>(req, 4096)
      if (!input || typeof input !== 'object' || Array.isArray(input) || input.operation !== upscale[2]) throw new HttpError(400, 'Image operation does not match the requested route')
      return await upscaleImage(res, requireUser(req), upscale[1], input), true
    }
    const againImage = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/images\/([0-9a-f-]{36})\/again$/.exec(path)
    if (againImage && method === 'POST') return await generateAnother(res, requireUser(req), againImage[1], againImage[2]), true
    // A thread's subagents: the list, starting one, putting the finished ones away, a stream of their cards and changes, the user's message to one, Stop.
    const subagents = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/subagents(?:\/(watch|dismiss)|\/([0-9a-f-]{36})\/(message|stop))?$/.exec(path)
    if (subagents) {
      const [, tid, watch, child, action] = subagents
      if (!watch && !child && read) return json(res, 200, listSubagents(requireUser(req), tid)), true
      if (!watch && !child && method === 'POST') return json(res, 200, await startSubagentAsUser(requireUser(req), tid, await readJson(req, 16 * 1024 * 1024))), true
      if (watch === 'dismiss' && method === 'POST') return json(res, 200, dismissSubagents(requireUser(req), tid, await readJson(req, 1024))), true
      if (watch === 'watch' && read) return watchSubagents(res, requireUser(req), tid), true
      if (action === 'message' && method === 'POST') return json(res, 200, messageSubagentAsUser(requireUser(req), tid, child, await readJson(req, 64 * 1024))), true
      if (action === 'stop' && method === 'POST') return json(res, 200, stopSubagentAsUser(requireUser(req), tid, child)), true
    }
    // One message in full: what a window with short texts asks for when one is opened.
    const agentMessage = /^\/api\/agents\/threads\/([0-9a-f-]{36})\/messages\/(\d{1,15})$/.exec(path)
    if (agentMessage && read) return json(res, 200, getMessage(requireUser(req), agentMessage[1], agentMessage[2])), true
    const agentThread = /^\/api\/agents\/threads\/([0-9a-f-]{36})(\/messages|\/follow|\/stop|\/approve|\/answer|\/result|\/claim|\/title|\/retitle|\/context|\/room|\/stats|\/queue|\/override|\/retry|\/rewind|\/branch|\/share|\/bank|\/mail-reads|\/plugin-grants|\/queue\/[0-9a-f-]{36}(?:\/send|\/move)?)?$/.exec(path)
    if (agentThread) {
      const [, tid, sub] = agentThread
      // ?tail= (and &before=): a window of a long thread, its latest messages or the ones before an id; &lean=1: its long texts short.
      if (!sub && read) return json(res, 200, getThread(requireUser(req), tid, pageQuery(url.searchParams))), true
      if (!sub && method === 'PATCH') return json(res, 200, await updateThread(requireUser(req), tid, await readJson(req, 4096))), true
      if (!sub && method === 'DELETE') return deleteThread(requireUser(req), tid), json(res, 200, { ok: true }), true
      if (sub === '/messages' && method === 'POST') {
        const user = requireUser(req)
        return await runTurn(res, user, tid, await readJson(req, 16 * 1024 * 1024)), true
      }
      if (sub === '/follow' && read) return followThread(res, requireUser(req), tid, url.searchParams.get('client'), pageQuery(url.searchParams)), true
      if (sub === '/result' && method === 'POST') return clientResult(requireUser(req), tid, await readJson(req, 1024 * 1024)), json(res, 200, { ok: true }), true
      if (sub === '/claim' && method === 'POST') return json(res, 200, claimClientCall(requireUser(req), tid, await readJson(req, 4 * 1024))), true
      if (sub === '/stop' && method === 'POST') return stopThread(requireUser(req), tid), json(res, 200, { ok: true }), true
      if (sub === '/title' && method === 'POST') return json(res, 200, await suggestTitle(requireUser(req), tid)), true
      if (sub === '/retitle' && method === 'POST') return json(res, 200, await regenerateTitle(requireUser(req), tid)), true
      if (sub === '/context' && read) return json(res, 200, await contextOf(requireUser(req), tid)), true
      // What sending a message this big (chars, pictures, pages) would first do: the app's send button says it.
      if (sub === '/room' && read) return json(res, 200, await roomAhead(requireUser(req), tid, url.searchParams)), true
      if (sub === '/stats' && read) return json(res, 200, threadStats(requireUser(req), tid)), true
      if (sub === '/answer' && method === 'POST') return answer(requireUser(req), tid, await readJson(req, 64 * 1024)), json(res, 200, { ok: true }), true
      if (sub === '/approve' && method === 'POST') return approve(requireUser(req), tid, await readJson(req, 8192)), json(res, 200, { ok: true }), true
      // May the model it runs on see the bank data in this thread? The user's answer to that question.
      if (sub === '/bank' && method === 'POST') return json(res, 200, setThreadBank(requireUser(req), tid, await readJson(req, 1024))), true
      // Mail reads allowed for a while (from a read's card) end now: the × on the thread's chip.
      if (sub === '/mail-reads' && method === 'DELETE') return json(res, 200, revokeMailReads(requireUser(req), tid)), true
      if (sub === '/plugin-grants' && method === 'DELETE') return json(res, 200, revokePluginGrantInThread(requireUser(req), tid, url.searchParams.get('plugin') ?? '', url.searchParams.get('tool') ?? '')), true
      // Retry runs the last turn again (streamed like a message); Rewind cuts the thread back to one of your messages.
      if (sub === '/retry' && method === 'POST') {
        const user = requireUser(req)
        return await retryTurn(res, user, tid, await readJson(req, 4096)), true
      }
      if (sub === '/branch' && method === 'POST') return json(res, 200, branchThread(requireUser(req), tid, await readJson(req, 1024))), true
      if (sub === '/rewind' && method === 'POST') return json(res, 200, await rewind(requireUser(req), tid, await readJson(req, 1024))), true
      // A shared link: a snapshot of the thread, or of one answer, readable by anyone with the link.
      if (sub === '/share' && method === 'POST') return json(res, 200, createShare(req, requireUser(req), tid, await readJson(req, 1024))), true
      // The queue: messages written while it works, sent one by one when it is done (or now).
      if (sub === '/queue' && method === 'POST') return json(res, 200, enqueue(requireUser(req), tid, await readJson(req, 16 * 1024 * 1024))), true
      if (sub === '/override' && method === 'POST') return json(res, 200, override(requireUser(req), tid, await readJson(req, 16 * 1024 * 1024))), true
      const queued = sub?.startsWith('/queue/') ? sub.split('/') : null
      if (queued && !queued[3] && method === 'PATCH') return json(res, 200, editQueued(requireUser(req), tid, queued[2], await readJson(req, 16 * 1024 * 1024))), true
      if (queued && !queued[3] && method === 'DELETE') return json(res, 200, removeQueued(requireUser(req), tid, queued[2])), true
      if (queued?.[3] === 'send' && method === 'POST') return json(res, 200, sendQueued(requireUser(req), tid, queued[2])), true
      if (queued?.[3] === 'move' && method === 'POST') return json(res, 200, moveQueued(requireUser(req), tid, queued[2], await readJson(req, 1024))), true
    }
    // The user's shared links (?thread= for one thread's), and Stop sharing.
    if (path === '/api/agents/shares' && read) {
      const thread = url.searchParams.get('thread')
      return json(res, 200, listShares(req, requireUser(req), thread && /^[0-9a-f-]{36}$/.test(thread) ? thread : null)), true
    }
    const shareToken = /^\/api\/agents\/shares\/([^/]+)$/.exec(path)?.[1]
    if (shareToken && method === 'DELETE') {
      if (!isShareToken(shareToken)) throw new HttpError(404, 'No such shared link')
      return deleteShare(requireUser(req), shareToken), json(res, 200, { ok: true }), true
    }
    // Background tasks (server/agentTasks.ts): tasks, their runs, answers to what a run asks, the live view.
    if ((path.startsWith('/api/agents/tasks') || path.startsWith('/api/agents/task-runs/')) && (await handleAgentTasksApi(req, res, url, method, requireUser(req)))) return true
    if (path === '/api/agents/prompt' && read) return json(res, 200, await agentsPrompt(requireUser(req), url.searchParams.has('fresh'))), true
    if (path === '/api/agents/mention-tools' && read) { requireUser(req); return json(res, 200, mentionTools()), true }
    if (path === '/api/agents/skill-config' && read) return json(res, 200, skillConfig(requireUser(req))), true
    if (path === '/api/agents/skill-config' && method === 'PUT') return json(res, 200, saveSkillConfig(requireUser(req), await readJson(req, 64 * 1024))), true
    if (path === '/api/agents/skills' && read) return json(res, 200, await skillsList(requireUser(req), url.searchParams)), true
    if (path === '/api/agents/skills/install' && method === 'POST') return json(res, 200, await skillsInstall(requireUser(req), await readJson(req, 8192))), true
    if (path === '/api/agents/skills/remove' && method === 'POST') return await skillsRemove(requireUser(req), await readJson(req, 8192)), json(res, 200, { ok: true }), true
    const skillName = /^\/api\/agents\/skills\/([\w.-]{1,64})$/.exec(path)?.[1]
    if (skillName && read) return json(res, 200, await skillInfo(requireUser(req), skillName, url.searchParams)), true
    if (path === '/api/agents/images/observations' && handleImageObservationsApi(req, res, requireUser(req), path)) return true
    if ((path === '/api/agents/images/lora-details' || path === '/api/agents/images/lora-preview') && (await handleLoraPreviewApi(req, res, url, requireUser(req)))) return true
    if (path === '/api/agents/images/model-details' && (await handleModelIntelApi(req, res, url, requireUser(req)))) return true
    // The Video Studio (server/agentVideo.ts): projects, keyframes, render jobs and the videos.
    if ((path === '/api/video' || path.startsWith('/api/video/')) && (await handleVideoApi(req, res, url, method, requireUser(req)))) return true
    // The Image Studio (server/agentImageStudio.ts): manual generation, its history and uploads.
    if (path.startsWith('/api/agents/images/studio') && (await handleStudioApi(req, res, url, method, requireUser(req)))) return true
    // Voice calls (server/agentCall.ts): whether they are offered, and the voices' samples. The call itself is a WebSocket.
    if (path.startsWith('/api/agents/call') && (await handleCallApi(req, res, path, method))) return true
    // Dictation where the browser has no speech recognition (server/agentTranscribe.ts).
    if (path === '/api/agents/transcribe' && (await handleTranscribeApi(req, res, method, requireUser(req)))) return true
    // Dictation's personal vocabulary (server/dictationTerms.ts).
    if (path.startsWith('/api/agents/dictation/terms') && (await handleDictationTermsApi(req, res, url, method, requireUser(req)))) return true
    // OpenAI pictures and the icon library (server/agentOpenAI.ts): the key, Sign in with ChatGPT, icons by slug.
    if ((path.startsWith('/api/agents/openai') || path.startsWith('/api/agents/icons')) && (await handleOpenAIApi(req, res, path, method, requireUser(req)))) return true
    // Custom OpenAI-compatible API endpoints (server/agentCustomOpenAI.ts).
    if ((path === '/api/agents/custom-openai' || path.startsWith('/api/agents/custom-openai/')) && (await handleCustomOpenAIApi(req, res, path, method, requireUser(req)))) return true
    if ((path === '/api/agents/plugins' || path.startsWith('/api/agents/plugins/') || path === '/api/agents/plugin-grants') && (await handlePluginsApi(req, res, url, method))) return true
    // Pictures find_image kept (server/findImage.ts): /api/agents/images/w…, the account's own only.
    if (path.startsWith('/api/agents/images/w') && handleFoundImageApi(req, res, path, method, requireUser(req))) return true
    if (path.startsWith('/api/agents/images') && (await handleImageApi(req, res, url, method, requireUser(req)))) return true
    if (path.startsWith('/api/agents/websearch') && (await handleWebSearchApi(req, res, url, method, requireUser(req)))) return true
    if (path === '/api/agents/projects' && read) return json(res, 200, listProjects(requireUser(req))), true
    if (path === '/api/agents/projects' && method === 'POST') return json(res, 200, createProject(requireUser(req), await readJson(req, 4096))), true
    if (path === '/api/agents/projects/order' && method === 'PUT') return json(res, 200, orderProjects(requireUser(req), await readJson(req, 16 * 1024))), true
    const projectId = /^\/api\/agents\/projects\/(\d+)$/.exec(path)?.[1]
    if (projectId && method === 'PATCH') return json(res, 200, renameProject(requireUser(req), projectId, await readJson(req, 4096))), true
    if (projectId && method === 'DELETE') return deleteProject(requireUser(req), projectId), json(res, 200, { ok: true }), true
    if (path === '/api/agents/memories' && method === 'POST') return json(res, 200, addMemory(requireUser(req), await readJson(req, 8192))), true
    if (path.startsWith('/api/agents/image-profiles') && await handleImageProfileApi(req, res, requireUser(req), path)) return true
    if (path === '/api/agents/memories' && read) return json(res, 200, listMemories(requireUser(req))), true
    const memoryId = /^\/api\/agents\/memories\/(\d+)$/.exec(path)?.[1]
    if (memoryId && method === 'PATCH') return json(res, 200, updateMemory(requireUser(req), memoryId, await readJson(req, 8192))), true
    if (memoryId && method === 'DELETE') return deleteMemory(requireUser(req), Number(memoryId)), json(res, 200, { ok: true }), true
    // Mail reads (the agent's mail searches and reads): ask each time (the default), or always allowed.
    if (path === '/api/agents/mail-reads' && read) return json(res, 200, getMailReads(requireUser(req))), true
    if (path === '/api/agents/mail-reads' && method === 'PUT') return json(res, 200, setMailReads(requireUser(req), await readJson(req, 1024))), true
    // Web sites the user allowed for good: their threads read addresses there without asking.
    if (path === '/api/agents/sites' && read) return json(res, 200, listSites(requireUser(req))), true
    if (path === '/api/agents/sites' && method === 'POST') return json(res, 200, allowSite(requireUser(req), await readJson(req, 4096))), true
    const siteHost = /^\/api\/agents\/sites\/([a-z0-9.-]{1,253})$/i.exec(path)?.[1]
    if (siteHost && method === 'DELETE') return json(res, 200, removeSite(requireUser(req), siteHost)), true
    // The notification hub (server/notifier.ts): the account's list (the bell), changes to it, a
    // page's live stream and heartbeat, and notifications a page noticed itself.
    if (path === '/api/notifications' && read) return json(res, 200, { entries: listEntries(requireUser(req)) }), true
    if (path === '/api/notifications' && method === 'POST') return json(res, 200, noticeFromPage(requireUser(req), await readJson(req, 8 * 1024))), true
    if (path === '/api/notifications' && method === 'PATCH') return json(res, 200, changeEntries(requireUser(req), await readJson(req, 64 * 1024))), true
    if (path === '/api/notifications/stream' && read) return openStream(req, res, requireUser(req), url.searchParams.get('page')), true
    if (path === '/api/notifications/presence' && method === 'POST') {
      const user = requireUser(req)
      const body = await readJson<{ page?: unknown; visible?: unknown; timeZone?: unknown }>(req, 1024)
      // Only said while someone is using the device (src/os/notifyStream.ts): for an account without a time zone yet, and that the check-in was seen.
      if (body.timeZone !== undefined) noteZone(user.id, body.timeZone)
      return json(res, 200, presence(user, body)), true
    }
    // Web Push (server/webpush.ts): the server's public key, this browser's subscription, a test.
    if (path === '/api/push/key' && read) return requireUser(req), json(res, 200, pushPublicKey()), true
    if (path === '/api/push/subscription' && method === 'POST') return json(res, 200, subscribe(requireUser(req), sessionKey(req)!, await readJson(req, 8 * 1024))), true
    if (path === '/api/push/subscription' && method === 'DELETE') return json(res, 200, unsubscribe(requireUser(req), await readJson(req, 8 * 1024))), true
    if (path === '/api/push/test' && method === 'POST') return json(res, 200, await pushToUser(requireUser(req), { title: 'MvL OS', body: 'Push notifications work on this device.', tag: 'push-test', url: '/' })), true
    if (path === '/api/preview' && read) {
      requireUser(req) // fetches other sites on request: the signed-in user only
      const res2 = await linkPreview(url.searchParams.get('url') ?? '')
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', ...SECURITY }).end(JSON.stringify(res2))
      return true
    }
    if (path === '/api/inbox' && read) return json(res, 200, await inbox(requireUser(req), url.searchParams.has('fresh'))), true

    if (path === '/api/search' && read) return json(res, 200, await search(requireUser(req), url.searchParams.get('q') ?? '')), true
    // Settings → Code hosts: the GitHub organisations and whether this site's OAuth app reaches them.
    if (path === '/api/code/orgs' && read) return json(res, 200, await orgAccess(requireUser(req), url.searchParams.get('fresh') === '1')), true
    // The Git app (server/git.ts): repositories, pull requests, issues and commits; comments and your own descriptions can be written.
    if (path === '/api/repos' || path.startsWith('/api/repos/')) return await handleGitApi(req, res, url, requireUser(req))
    // The Mail app over JMAP (server/jmap.ts): accounts, mailboxes, conversations, drafts, sending and attachments.
    if (path.startsWith('/api/mail/')) return await handleMailApi(req, res, url)
    // Mail, Contacts, Calendar and Tasks together (server/pim.ts): invitations, a contact's mail and events, tasks from mail.
    if (path.startsWith('/api/pim/') && (await handlePimApi(req, res, url, method, requireUser(req)))) return true

    throw new HttpError(404, 'Not found')
  } catch (e) {
    if (res.headersSent) return true
    // No valid session: the page's account cookie goes too (src/os/accountSpace.ts).
    if (e instanceof HttpError) json(res, e.status, { error: e.message }, e.status === 401 && !currentUser(req) ? { 'Set-Cookie': uidCookieFix(req, null) } : {})
    else {
      console.error(e)
      json(res, 500, { error: 'Something went wrong' })
    }
    return true
  }
}
