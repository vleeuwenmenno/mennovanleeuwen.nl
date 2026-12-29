import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// The site's only persistent state: users, their sessions, linked Gitea/Forgejo
// instances, a linked Google Calendar, synced desktop state (notes, window layout, launchers) and
// the Minecraft server's history. One SQLite file in DATA_DIR (default ./data), opened on first use.
//
// Access tokens and passwords (GitHub, Gitea, Google, CalDAV, updown.io, Ollama) are encrypted at rest
// with AES-256-GCM. The key comes from SESSION_SECRET, or a random one generated once into
// DATA_DIR/secret.key.
//
// The database holds plaintext user data, so on every start DATA_DIR is set to 0700 and mvlos.db
// (plus its -wal and -shm files) and secret.key to 0600: existing installs are corrected too, not
// just new ones. The private directory keeps the WAL/SHM files closed to other users whatever
// mode SQLite gives them. Windows has no POSIX modes, so nothing is changed there.

const DATA_DIR = resolve(process.env.DATA_DIR ?? 'data')
/** The private data folder (0700), for modules that keep files of their own there. */
export const dataDir = () => DATA_DIR
const POSIX = process.platform !== 'win32'

let db: DatabaseSync | null = null
let key: Buffer | null = null

function privateDir() {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
  if (POSIX) chmodSync(DATA_DIR, 0o700)
}

function privateFile(file: string) {
  if (POSIX && existsSync(file)) chmodSync(file, 0o600)
}

function secret(): Buffer {
  if (process.env.SESSION_SECRET) return Buffer.from(process.env.SESSION_SECRET, 'utf8')
  const file = join(DATA_DIR, 'secret.key')
  privateDir()
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600 })
  privateFile(file)
  return Buffer.from(readFileSync(file, 'utf8').trim(), 'base64')
}

// Installed by privateRequest without importing auth back into this storage module. Every local
// commit uses the current request/aggregate authority, including helpers that await providers.
const rollbackOnly = (sql: string) => /^\s*ROLLBACK(?:\s+TRANSACTION)?\s*;?\s*$/i.test(sql)
let checkWrite = () => {}
export const guardDatabaseWrites = (check: () => void) => { checkWrite = check }

export function database(): DatabaseSync {
  if (db) return db
  privateDir()
  const file = join(DATA_DIR, 'mvlos.db')
  if (!existsSync(file)) closeSync(openSync(file, 'a', 0o600))
  privateFile(file)
  db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      github_id INTEGER UNIQUE,
      login TEXT NOT NULL,
      name TEXT,
      avatar TEXT,
      github_token TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS forges (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      base_url TEXT NOT NULL,
      username TEXT NOT NULL,
      token TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS state (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, key)
    );
    CREATE TABLE IF NOT EXISTS integrations (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      secret TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, name)
    );
    CREATE TABLE IF NOT EXISTS caldav (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      base_url TEXT NOT NULL,
      username TEXT NOT NULL,
      password TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS google (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      refresh_token TEXT NOT NULL,
      access_token TEXT,
      expires_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    -- The Minecraft server, pinged every 30 s (server/minecraft.ts): one row per ping, and one
    -- per player visit, open (left_at NULL) while they are still on.
    CREATE TABLE IF NOT EXISTS mc_samples (
      at INTEGER PRIMARY KEY,
      online INTEGER NOT NULL,
      players INTEGER NOT NULL,
      latency INTEGER
    );
    CREATE TABLE IF NOT EXISTS mc_sessions (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      joined_at INTEGER NOT NULL,
      left_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS mc_sessions_open ON mc_sessions (left_at);
    -- Players hiding their name used to be recorded as "Anonymous Player" (not a valid name).
    DELETE FROM mc_sessions WHERE name = 'Anonymous Player';
    -- Nor are glued-together RCON answers ("There are 0 of a max of 20 players online:"): no real
    -- name has a space or runs past 16 characters.
    DELETE FROM mc_sessions WHERE name LIKE '% %' OR length(name) > 16;
    -- The Agents app (server/agents.ts): threads with their messages, and what the agent was asked
    -- to remember about the user across threads.
    CREATE TABLE IF NOT EXISTS agent_threads (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      mode TEXT NOT NULL,
      model TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_threads_user ON agent_threads (user_id, updated_at);
    CREATE TABLE IF NOT EXISTS agent_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      thinking TEXT,
      tool_calls TEXT,
      tool_name TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_messages_thread ON agent_messages (thread_id, id);
    CREATE TABLE IF NOT EXISTS agent_image_source_aliases (
      source_id TEXT NOT NULL,
      message_id INTEGER NOT NULL REFERENCES agent_messages(id) ON DELETE CASCADE,
      PRIMARY KEY (source_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS agent_image_source_aliases_message ON agent_image_source_aliases(message_id);
    CREATE TABLE IF NOT EXISTS agent_images (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      body BLOB NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_images_thread ON agent_images (thread_id);
    CREATE TABLE IF NOT EXISTS agent_image_masks (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL,
      body BLOB NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_image_masks_thread ON agent_image_masks(thread_id);
    CREATE TABLE IF NOT EXISTS agent_memories (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      thread_id TEXT,
      created_at INTEGER NOT NULL
    );
  `)
  privateFile(`${file}-wal`)
  privateFile(`${file}-shm`)
  // Added later: which save made a synced state's version (server/state.ts).
  if (!(db.prepare('PRAGMA table_info(state)').all() as { name: string }[]).some((c) => c.name === 'write_id')) db.exec('ALTER TABLE state ADD COLUMN write_id TEXT')
  // Added later: the scopes Google granted (editing needs calendar.events).
  if (!(db.prepare('PRAGMA table_info(google)').all() as { name: string }[]).some((c) => c.name === 'scopes')) db.exec('ALTER TABLE google ADD COLUMN scopes TEXT')
  // Added later: which tool groups a thread may use (JSON; null for all), and files attached to a message.
  if (!(db.prepare('PRAGMA table_info(agent_threads)').all() as { name: string }[]).some((c) => c.name === 'tools')) db.exec('ALTER TABLE agent_threads ADD COLUMN tools TEXT')
  if (!(db.prepare('PRAGMA table_info(agent_messages)').all() as { name: string }[]).some((c) => c.name === 'attachments')) db.exec('ALTER TABLE agent_messages ADD COLUMN attachments TEXT')
  // Added later: projects (threads grouped in the sidebar, with a memory of their own), pinned
  // threads, and memories sorted by scope (the user, or one project) and category ("People/Friends").
  db.exec(`CREATE TABLE IF NOT EXISTS agent_projects (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`)
  const cols = (t: string) => (db!.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name)
  if (!cols('agent_threads').includes('project_id')) db.exec('ALTER TABLE agent_threads ADD COLUMN project_id INTEGER')
  if (!cols('agent_threads').includes('pinned')) db.exec('ALTER TABLE agent_threads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
  if (!cols('agent_memories').includes('project_id')) db.exec('ALTER TABLE agent_memories ADD COLUMN project_id INTEGER')
  if (!cols('agent_memories').includes('category')) db.exec("ALTER TABLE agent_memories ADD COLUMN category TEXT NOT NULL DEFAULT ''")
  if (!cols('agent_memories').includes('updated_at')) db.exec('ALTER TABLE agent_memories ADD COLUMN updated_at INTEGER')
  // A thread's todo list, for long jobs: the agent keeps it up to date, the window shows it.
  if (!cols('agent_threads').includes('todos')) db.exec('ALTER TABLE agent_threads ADD COLUMN todos TEXT')
  // The notification hub (server/notifier.ts): each account's notification list (the bell, on every
  // device), and what was sent once already.
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT,
    title TEXT NOT NULL,
    body TEXT,
    icon TEXT,
    action TEXT,
    at INTEGER NOT NULL,
    read INTEGER NOT NULL DEFAULT 0
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, at)')
  db.exec(`CREATE TABLE IF NOT EXISTS notify_once (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  )`)
  // Web Push (server/webpush.ts): the browsers and installed apps the user turned push on for.
  db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    keys TEXT NOT NULL,
    device TEXT,
    created_at INTEGER NOT NULL
  )`)
  // Added later: the session that made the subscription (sessions.id). Messages only go to
  // subscriptions whose session is still valid, and signing out removes them (server/webpush.ts).
  if (!cols('push_subscriptions').includes('session_id')) db.exec('ALTER TABLE push_subscriptions ADD COLUMN session_id TEXT')
  // A quick answer asked from Spotlight: kept out of the Agents app until it is continued there.
  if (!cols('agent_threads').includes('quick')) db.exec('ALTER TABLE agent_threads ADD COLUMN quick INTEGER NOT NULL DEFAULT 0')
  // Added later: open sign-up. When someone was last seen, whether (and why) they were banned, and
  // the GitHub scopes their token has; app-wide settings the admin changes (registration, the cap).
  if (!cols('users').includes('last_seen_at')) db.exec('ALTER TABLE users ADD COLUMN last_seen_at INTEGER')
  if (!cols('users').includes('banned_at')) db.exec('ALTER TABLE users ADD COLUMN banned_at INTEGER')
  if (!cols('users').includes('ban_reason')) db.exec('ALTER TABLE users ADD COLUMN ban_reason TEXT')
  if (!cols('users').includes('github_scopes')) db.exec('ALTER TABLE users ADD COLUMN github_scopes TEXT')
  // Added later: whether an admin switched the Python runner on for the account (server/agentPython.ts). Off by default.
  if (!cols('users').includes('python_runner')) db.exec('ALTER TABLE users ADD COLUMN python_runner INTEGER NOT NULL DEFAULT 0')
  if (!cols('users').includes('artifact_view')) db.exec('ALTER TABLE users ADD COLUMN artifact_view INTEGER NOT NULL DEFAULT 0')
  db.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  // Per-account limits an admin set (server/limits.ts): one row per account and limit; value NULL is Unlimited.
  // No row: the account follows its tier's default.
  db.exec(`CREATE TABLE IF NOT EXISTS user_limits (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    limit_id TEXT NOT NULL,
    value INTEGER,
    PRIMARY KEY (user_id, limit_id)
  )`)
  // Added later: a thread's work folder (JSON {repo, path, label}) and its permission mode, for
  // the terminal's agents command and the file tools.
  if (!cols('agent_threads').includes('workdir')) db.exec('ALTER TABLE agent_threads ADD COLUMN workdir TEXT')
  if (!cols('agent_threads').includes('permission')) db.exec('ALTER TABLE agent_threads ADD COLUMN permission TEXT')
  // Added later: how many tokens a thread's last reply took up in the model's context.
  if (!(db.prepare('PRAGMA table_info(agent_threads)').all() as { name: string }[]).some((c) => c.name === 'context_tokens')) db.exec('ALTER TABLE agent_threads ADD COLUMN context_tokens INTEGER')
  // Added later: messages written while a turn runs, waiting to be sent next (JSON, server/agents.ts).
  if (!cols('agent_threads').includes('queue')) db.exec('ALTER TABLE agent_threads ADD COLUMN queue TEXT')
  // Added later: when the thread's turns started (set while they run, so a crash is noticed on the
  // next start), and how the last turn was cut short (JSON {reason, error?, at}), for Retry.
  if (!cols('agent_threads').includes('turn_at')) db.exec('ALTER TABLE agent_threads ADD COLUMN turn_at INTEGER')
  if (!cols('agent_threads').includes('interrupted')) db.exec('ALTER TABLE agent_threads ADD COLUMN interrupted TEXT')
  // Added later: keeping titles up to date (server/agents.ts). Who set the title ('user' when it
  // was renamed by hand, which the automatic check never overrides; 'first' for a first title made
  // from the first message that is named again after the first answer; NULL or 'auto' otherwise), the
  // titles it had before (JSON [{title, until}], newest first), and the last message id when the
  // title was last decided on, so the check knows how much was said since.
  if (!cols('agent_threads').includes('title_source')) db.exec('ALTER TABLE agent_threads ADD COLUMN title_source TEXT')
  if (!cols('agent_threads').includes('title_history')) db.exec('ALTER TABLE agent_threads ADD COLUMN title_history TEXT')
  if (!cols('agent_threads').includes('title_mark')) db.exec('ALTER TABLE agent_threads ADD COLUMN title_mark INTEGER')
  // Always-on skills and rule instructions switched off in one thread (its chips; JSON list of
  // skill names and rule:<id>, src/data/agentSkillRules.ts).
  if (!cols('agent_threads').includes('skills_off')) db.exec('ALTER TABLE agent_threads ADD COLUMN skills_off TEXT')
  // The thinking effort picked for a thread (server/agentChatGPT.ts EFFORTS); null follows the mode.
  if (!cols('agent_threads').includes('effort')) db.exec('ALTER TABLE agent_threads ADD COLUMN effort TEXT')
  // Deferred tools the model loaded with load_tools in this thread (server/agentToolLoad.ts; JSON
  // list of names, in load order). NULL: none loaded yet.
  if (!cols('agent_threads').includes('loaded_tools')) db.exec('ALTER TABLE agent_threads ADD COLUMN loaded_tools TEXT')
  // The account's assistant: the one thread shown above the others (server/agentAssistant.ts). At
  // most one per account; nothing is made until it is first used.
  if (!cols('agent_threads').includes('assistant')) db.exec('ALTER TABLE agent_threads ADD COLUMN assistant INTEGER NOT NULL DEFAULT 0')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS agent_threads_assistant ON agent_threads (user_id) WHERE assistant = 1')
  // Its mode, permissions and folder are fixed (ASSISTANT_FIXED); 2.36.0 still let them be picked.
  db.exec("UPDATE agent_threads SET mode = 'quick', permission = 'auto', workdir = NULL WHERE assistant = 1")
  // Shared links to a thread or one answer (server/shares.ts): a snapshot taken when shared, read
  // by anyone with the token until it expires or is revoked. They go with their thread and account.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_shares (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    message_id INTEGER,
    title TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    views INTEGER NOT NULL DEFAULT 0
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_shares_user ON agent_shares (user_id, created_at)')
  db.exec('CREATE INDEX IF NOT EXISTS agent_shares_thread ON agent_shares (thread_id)')
  db.exec('CREATE INDEX IF NOT EXISTS agent_shares_expiry ON agent_shares (expires_at) WHERE expires_at IS NOT NULL')
  // Added later: web sites the user allowed for good ("Allow github.com" on a web read the agent
  // asked about), for all their threads, and why a web read ran without asking (shown on its row).
  db.exec(`CREATE TABLE IF NOT EXISTS agent_domains (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    host TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, host)
  )`)
  if (!cols('agent_messages').includes('checked')) db.exec('ALTER TABLE agent_messages ADD COLUMN checked TEXT')
  // Added later: mail reads (searches and reads of the Agents app's mail tools) the user allowed
  // always, for all their threads (Settings → Agents → Permissions). No row: they ask (the default).
  db.exec(`CREATE TABLE IF NOT EXISTS agent_mail_reads (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    always INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`)
  // The Photos app (server/photos.ts): the Seafile folders chosen as photo sources, the index of
  // the photos and videos in them (what EXIF says, read from each file's first bytes), and the
  // folders' Seafile ids from the last full walk (an unchanged id means nothing in it changed).
  db.exec(`CREATE TABLE IF NOT EXISTS photo_sources (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    repo TEXT NOT NULL,
    path TEXT NOT NULL,
    PRIMARY KEY (user_id, repo, path)
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS photos (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    repo TEXT NOT NULL,
    path TEXT NOT NULL,
    kind TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime INTEGER NOT NULL,
    file_id TEXT NOT NULL,
    taken_at INTEGER NOT NULL,
    taken_src TEXT NOT NULL,
    taken_offset TEXT,
    width INTEGER,
    height INTEGER,
    orientation INTEGER,
    make TEXT,
    model TEXT,
    lens TEXT,
    exposure REAL,
    fnumber REAL,
    iso INTEGER,
    focal REAL,
    focal35 REAL,
    lat REAL,
    lon REAL,
    alt REAL,
    thumb BLOB,
    favourite INTEGER NOT NULL DEFAULT 0,
    UNIQUE (user_id, repo, path)
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS photos_taken ON photos (user_id, taken_at)')
  db.exec(`CREATE TABLE IF NOT EXISTS photo_dirs (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    repo TEXT NOT NULL,
    path TEXT NOT NULL,
    dir_id TEXT NOT NULL,
    PRIMARY KEY (user_id, repo, path)
  )`)
  // Which Seafile account the index is of (its URL and username): linking another one starts over.
  db.exec(`CREATE TABLE IF NOT EXISTS photo_accounts (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    seafile TEXT NOT NULL,
    scanned_at INTEGER
  )`)

  // Tasks kept on the site itself (server/tasks.ts), for accounts without CalDAV task lists: lists,
  // and each task as its own VTODO text, so it is read and changed like a CalDAV one. `etag` counts
  // the task's versions.
  db.exec(`CREATE TABLE IF NOT EXISTS task_lists (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS task_items (
    list_id INTEGER NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
    uid TEXT NOT NULL,
    ics TEXT NOT NULL,
    etag INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (list_id, uid)
  )`)

  // The Agents app's icon library (server/agentOpenAI.ts): small PNGs by slug, per account, and
  // when each OpenAI picture was made, for the daily cap.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_icons (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    prompt TEXT NOT NULL,
    body BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, slug)
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS agent_image_usage (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_image_usage_user ON agent_image_usage (user_id, at)')
  // Real-world pictures the agents' find_image found (server/findImage.ts): downloaded once per
  // account by the server and served from /api/agents/images/<id>, so the browser never asks
  // the other site.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_found_images (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    source_url TEXT NOT NULL,
    page_url TEXT,
    title TEXT NOT NULL,
    mime TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    hash TEXT NOT NULL,
    body BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    used_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_found_images_source ON agent_found_images (user_id, source_url)')
  db.prepare('DELETE FROM agent_image_usage WHERE at < ?').run(Date.now() - 2 * 86400_000)

  // Added later: a compaction (server/agents.ts), saved as a message with role 'compact' whose
  // content is the summary; this says how it came about (JSON {auto, reason?, instructions?, …}).
  if (!cols('agent_messages').includes('compact')) db.exec('ALTER TABLE agent_messages ADD COLUMN compact TEXT')
  // Added later: the ids a branch's copy of a message had in the threads it came from (JSON list), so
  // what a summary points to by id is still found there (server/agentRecall.ts).
  if (!cols('agent_messages').includes('was')) db.exec('ALTER TABLE agent_messages ADD COLUMN was TEXT')
  // Thread stats (server/agentStats.ts): a reply's model call, a tool result's time. Older messages have none.
  if (!cols('agent_messages').includes('stats')) db.exec('ALTER TABLE agent_messages ADD COLUMN stats TEXT')
  if (!cols('agent_memories').includes('image_profile')) db.exec('ALTER TABLE agent_memories ADD COLUMN image_profile TEXT')
  if (!cols('agent_threads').includes('image_profile_id')) db.exec('ALTER TABLE agent_threads ADD COLUMN image_profile_id INTEGER')
  if (!cols('agent_memories').includes('image_learning')) db.exec('ALTER TABLE agent_memories ADD COLUMN image_learning TEXT')
  if (!cols('agent_images').includes('backend_scope')) db.exec('ALTER TABLE agent_images ADD COLUMN backend_scope TEXT')
  if (!cols('agent_images').includes('metadata')) db.exec('ALTER TABLE agent_images ADD COLUMN metadata TEXT')
  // Added later: masks the agent made with make_image_mask (origin 'auto') keep what they selected
  // (target, exclude, coverage, bounding box) so the thread can list and show every attempt.
  if (!cols('agent_image_masks').includes('origin')) db.exec("ALTER TABLE agent_image_masks ADD COLUMN origin TEXT NOT NULL DEFAULT 'editor'")
  if (!cols('agent_image_masks').includes('details')) db.exec('ALTER TABLE agent_image_masks ADD COLUMN details TEXT')
  if (!cols('agent_threads').includes('image_config')) db.exec('ALTER TABLE agent_threads ADD COLUMN image_config TEXT')
  // Agent tasks (server/agentTasks.ts): one-off and scheduled background runs of an agent, each
  // run in a hidden thread (agent_threads.quick = 3) whose messages are its transcript. JSON
  // columns hold the schedule, the permission policy (versioned: each run keeps the version and a
  // copy of what it ran under), where reports go, the per-run caps and the options. A run waiting
  // for the user keeps the calls it asks about in `pending` until `deadline`; agent_task_jobs holds
  // what is due later (an email when a notification was not seen in time, a report for a busy thread).
  db.exec(`CREATE TABLE IF NOT EXISTS agent_tasks (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    instruction TEXT NOT NULL,
    condition TEXT NOT NULL DEFAULT '',
    done_when TEXT NOT NULL DEFAULT '',
    schedule TEXT NOT NULL,
    timezone TEXT NOT NULL,
    state_note TEXT NOT NULL DEFAULT '',
    policy TEXT NOT NULL,
    policy_version INTEGER NOT NULL DEFAULT 1,
    report TEXT NOT NULL,
    caps TEXT NOT NULL,
    options TEXT NOT NULL,
    model TEXT,
    status TEXT NOT NULL,
    expires_at INTEGER,
    next_run_at INTEGER,
    last_run_at INTEGER,
    last_report_at INTEGER,
    failures INTEGER NOT NULL DEFAULT 0,
    created_from_thread TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_tasks_user ON agent_tasks (user_id, created_at)')
  db.exec('CREATE INDEX IF NOT EXISTS agent_tasks_due ON agent_tasks (status, next_run_at)')
  db.exec(`CREATE TABLE IF NOT EXISTS agent_task_runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    trigger TEXT NOT NULL,
    dry INTEGER NOT NULL DEFAULT 0,
    attempt INTEGER NOT NULL DEFAULT 0,
    quiet INTEGER NOT NULL DEFAULT 0,
    reported INTEGER NOT NULL DEFAULT 0,
    report_reason TEXT,
    summary TEXT,
    verdict TEXT,
    policy_version INTEGER NOT NULL,
    policy TEXT NOT NULL,
    queued_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    active_ms INTEGER NOT NULL DEFAULT 0,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    tool_calls INTEGER NOT NULL DEFAULT 0,
    thread_id TEXT,
    error TEXT,
    pending TEXT,
    deadline INTEGER,
    delivered TEXT
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_task_runs_task ON agent_task_runs (task_id, queued_at)')
  db.exec('CREATE INDEX IF NOT EXISTS agent_task_runs_status ON agent_task_runs (status)')
  db.exec(`CREATE TABLE IF NOT EXISTS agent_task_jobs (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES agent_task_runs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    data TEXT
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_task_jobs_due ON agent_task_jobs (due_at)')
  // Models that could not be reached lately (server/agentBackup.ts), by endpoint or, for a model
  // missing from a server that does answer, by model: so work does not each wait out the same
  // failure, and one notification says it is down and one that it is back.
  // The morning check-in (server/agentCheckin.ts): per account where it stands (the zone a
  // device was last used in, what was read up to when, what was sent and whether it was answered),
  // and the loose ends the night runs keep.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_checkin (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    zone TEXT,
    seen_at INTEGER,
    night_day TEXT,
    night_at INTEGER,
    seen_hash TEXT,
    morning_day TEXT,
    retry_at INTEGER,
    posted_day TEXT,
    posted_at INTEGER,
    posted_message INTEGER,
    settled INTEGER NOT NULL DEFAULT 1,
    streak INTEGER NOT NULL DEFAULT 0,
    declined TEXT,
    raised TEXT,
    last TEXT,
    tokens_day TEXT,
    tokens INTEGER NOT NULL DEFAULT 0
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS agent_loose_ends (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    what TEXT NOT NULL,
    why TEXT NOT NULL,
    kind TEXT NOT NULL,
    source_kind TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_title TEXT NOT NULL,
    due TEXT,
    state TEXT NOT NULL,
    until TEXT,
    edited INTEGER NOT NULL DEFAULT 0,
    declined INTEGER NOT NULL DEFAULT 0,
    mark TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_loose_ends_user ON agent_loose_ends (user_id, state)')
  db.exec(`CREATE TABLE IF NOT EXISTS agent_outages (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    model TEXT NOT NULL,
    since INTEGER NOT NULL,
    until INTEGER NOT NULL,
    tried INTEGER NOT NULL DEFAULT 0,
    notified INTEGER NOT NULL DEFAULT 0,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  )`)
  // New-mail tasks: the mail that matched a task, kept per task once (task, account, message), so
  // the same message delivered again, or seen again after a restart, never starts a second run.
  // `run_id` is null while it waits for its run; rows go after a week. A run keeps its own copy of
  // the mail that started it (agent_task_runs.trigger_mail); agent_tasks.mail_dropped counts mail
  // dropped while waiting (too many, or too old), told to the next run.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_task_mail (
    task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    email_id TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    added_at INTEGER NOT NULL,
    meta TEXT NOT NULL,
    run_id TEXT,
    PRIMARY KEY (task_id, account_id, email_id)
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_task_mail_waiting ON agent_task_mail (run_id, task_id, added_at)')
  if (!cols('agent_task_runs').includes('trigger_mail')) db.exec('ALTER TABLE agent_task_runs ADD COLUMN trigger_mail TEXT')
  // Message-IDs of mail tasks sent (their reports, a run's mail_send), a month long: a reply to one never starts a task.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_task_sent (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, message_id)
  )`)
  // A mail task's hours at its cap (JSON, the latest few hour numbers): three in a row pause it.
  if (!cols('agent_tasks').includes('mail_capped')) db.exec('ALTER TABLE agent_tasks ADD COLUMN mail_capped TEXT')
  if (!cols('agent_tasks').includes('mail_dropped')) db.exec('ALTER TABLE agent_tasks ADD COLUMN mail_dropped INTEGER NOT NULL DEFAULT 0')
  // A task's work folder ({repo, path, label}, JSON; null: none), taken from the thread it was made in.
  if (!cols('agent_tasks').includes('workdir')) db.exec('ALTER TABLE agent_tasks ADD COLUMN workdir TEXT')
  // A task's own backup model (null: the account's; 'never'), and a run's: what it ran on because
  // its model could not be reached, and, while it waits for one, when to try again and since when.
  if (!cols('agent_tasks').includes('backup')) db.exec('ALTER TABLE agent_tasks ADD COLUMN backup TEXT')
  if (!cols('agent_task_runs').includes('fallback')) db.exec('ALTER TABLE agent_task_runs ADD COLUMN fallback TEXT')
  if (!cols('agent_task_runs').includes('retry_at')) db.exec('ALTER TABLE agent_task_runs ADD COLUMN retry_at INTEGER')
  if (!cols('agent_task_runs').includes('waiting_since')) db.exec('ALTER TABLE agent_task_runs ADD COLUMN waiting_since INTEGER')
  if (!cols('agent_task_runs').includes('held')) db.exec('ALTER TABLE agent_task_runs ADD COLUMN held TEXT')
  // How a task that is over ended (src/data/agentTaskPolicy.ts TaskEnd), and when. Tasks that ended
  // before this was kept get what can be told: expired, a one-off that ran, a repeating one whose
  // last run reported done (finished), or a neutral "ended" (it was cancelled, or nothing says).
  if (!cols('agent_tasks').includes('ended_reason')) {
    db.exec('ALTER TABLE agent_tasks ADD COLUMN ended_reason TEXT')
    db.exec('ALTER TABLE agent_tasks ADD COLUMN ended_at INTEGER')
    backfillTaskEnds(db)
  }
  // A run's own model (Run now on another model; null: the task's), its number within the task
  // (run #n), and the chat thread it continues (report "Continue in the thread it was made in"):
  // the thread whose context it was seeded with, and the message it landed as there.
  if (!cols('agent_task_runs').includes('model')) db.exec('ALTER TABLE agent_task_runs ADD COLUMN model TEXT')
  if (!cols('agent_task_runs').includes('number')) db.exec('ALTER TABLE agent_task_runs ADD COLUMN number INTEGER')
  if (!cols('agent_task_runs').includes('origin_thread')) db.exec('ALTER TABLE agent_task_runs ADD COLUMN origin_thread TEXT')
  if (!cols('agent_task_runs').includes('origin_message')) db.exec('ALTER TABLE agent_task_runs ADD COLUMN origin_message INTEGER')
  db.exec('CREATE INDEX IF NOT EXISTS agent_task_runs_origin ON agent_task_runs (origin_thread, status)')
  // What the app keeps about a message beyond its text (JSON): a task run's block or quiet line in
  // the thread it continues, a subagent's overview in its parent's thread.
  if (!cols('agent_messages').includes('meta')) db.exec('ALTER TABLE agent_messages ADD COLUMN meta TEXT')
  // Voice calls (server/agentCall.ts): a message that was said, and what was heard of a reply the user
  // interrupted (JSON, VoiceMark in server/callSpeech.ts). agent_calls: a call's timings and counts,
  // numbers only (CallStats in src/data/callStats.ts); never sound, nor what was said.
  if (!cols('agent_messages').includes('voice')) db.exec('ALTER TABLE agent_messages ADD COLUMN voice TEXT')
  db.exec(`CREATE TABLE IF NOT EXISTS agent_calls (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    stats TEXT NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_calls_thread ON agent_calls (thread_id, started_at)')
  db.exec('CREATE INDEX IF NOT EXISTS agent_calls_user ON agent_calls (user_id, started_at)')
  // Subagents (server/agents.ts): a hidden child thread (agent_threads.quick = 4) a chat agent
  // started, owned by its parent thread, with its name, the model and mode it was spawned with and
  // what it may use. `spawned_after`: the parent's user message it was spawned under (a rewind to
  // it or before drops the child and its late results). `status`: running, idle, stopped, failed
  // or interrupted. agent_inbox: what waits for a thread to read at its next round boundary, so
  // nobody writes into a running thread: a child's result for its parent, a message for a busy child.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_subagents (
    id TEXT PRIMARY KEY REFERENCES agent_threads(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_thread TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    spec TEXT NOT NULL,
    spawned_after INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    active_ms INTEGER NOT NULL DEFAULT 0,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    tool_calls INTEGER NOT NULL DEFAULT 0,
    last_output TEXT,
    error TEXT
  )`)
  // `dismissed`: finished and put away by the user (or by their next message): no longer in the card
  // above the message box. Those from before it existed are.
  if (!cols('agent_subagents').includes('dismissed')) {
    db.exec('ALTER TABLE agent_subagents ADD COLUMN dismissed INTEGER')
    db.exec("UPDATE agent_subagents SET dismissed = 1 WHERE status != 'running'")
  }
  db.exec('CREATE INDEX IF NOT EXISTS agent_subagents_parent ON agent_subagents (parent_thread, created_at)')
  db.exec(`CREATE TABLE IF NOT EXISTS agent_inbox (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_inbox_thread ON agent_inbox (thread_id, id)')
  // The Video Studio (server/agentVideo.ts): projects (the timeline, revisioned), keyframe pictures
  // (small PNGs, kept here), render jobs (run by the server, not the browser; a restart marks the
  // ones it was running interrupted) and the videos they made. The video files themselves live on
  // disk in DATA_DIR/videos/<user>/, counted in the account's quota through agent_videos.bytes.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_video_projects (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 1,
    title TEXT NOT NULL,
    data TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'studio',
    thread_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_video_projects_user ON agent_video_projects (user_id, updated_at)')
  db.exec(`CREATE TABLE IF NOT EXISTS agent_video_sources (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    body BLOB NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    origin_id TEXT
  )`)
  // The picture a keyframe was copied from (an image id or attachment:…), so a second copy reuses it.
  if (!cols('agent_video_sources').includes('origin_id')) db.exec('ALTER TABLE agent_video_sources ADD COLUMN origin_id TEXT')
  db.exec(`CREATE TABLE IF NOT EXISTS agent_video_jobs (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    segment INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    render TEXT NOT NULL,
    backend_scope TEXT NOT NULL,
    prompt_id TEXT,
    progress TEXT,
    error TEXT,
    video_id TEXT,
    origin TEXT NOT NULL DEFAULT 'studio',
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_video_jobs_user ON agent_video_jobs (user_id, created_at)')
  db.exec('CREATE INDEX IF NOT EXISTS agent_video_jobs_status ON agent_video_jobs (status)')
  db.exec(`CREATE TABLE IF NOT EXISTS agent_videos (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT,
    job_id TEXT,
    name TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    frames INTEGER NOT NULL,
    fps INTEGER NOT NULL,
    settings TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_videos_user ON agent_videos (user_id, created_at)')
  // Agents plugins (server/agentPlugins.ts): MCP servers an account added, the first kind of plugin.
  // Everything about a connection (OAuth tokens, the registered client, a static header, stdio
  // environment values) is in `secrets`, encrypted; `tools` is the server's cached tool list.
  // Each account's own: nothing here is shared between accounts.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_plugins (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'mcp',
    name TEXT NOT NULL,
    url TEXT,
    stdio TEXT,
    transport TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    auth TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    secrets TEXT,
    scopes TEXT,
    tools TEXT,
    server_info TEXT,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (user_id, name)
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS agent_plugin_calls (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plugin_id TEXT NOT NULL,
    server TEXT NOT NULL,
    tool TEXT NOT NULL,
    args TEXT,
    status TEXT NOT NULL,
    error TEXT,
    ms INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS agent_plugin_calls_user ON agent_plugin_calls (user_id, plugin_id, id)')
  // Plugin tools the user always allows (server/agentPlugins.ts): by the server's own tool name, with
  // a fingerprint of what was approved. A tool that changed since then asks again.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_plugin_grants (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plugin_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, plugin_id, tool)
  )`)
  // Storage sums per account (server/quota.ts) on tables whose other indexes don't start with the account.
  db.exec('CREATE INDEX IF NOT EXISTS task_lists_user ON task_lists (user_id)')
  db.exec('CREATE INDEX IF NOT EXISTS agent_task_runs_user ON agent_task_runs (user_id)')
  db.exec('CREATE INDEX IF NOT EXISTS agent_task_mail_user ON agent_task_mail (user_id)')
  // Added later: the read-only tool a plugin's names are learned from for dictation (server/agentPlugins.ts learnNames), and when it last ran.
  if (!cols('agent_plugins').includes('learn_tool')) db.exec('ALTER TABLE agent_plugins ADD COLUMN learn_tool TEXT')
  if (!cols('agent_plugins').includes('learned_at')) db.exec('ALTER TABLE agent_plugins ADD COLUMN learned_at INTEGER')
  // Added later: "Trust with bank data" (server/agentPlugins.ts BankTrust): what may run without a card in a thread with bank data, or null.
  if (!cols('agent_plugins').includes('bank_trust')) db.exec('ALTER TABLE agent_plugins ADD COLUMN bank_trust TEXT')
  // Added later: marks whose data a plugin returns (server/agentPlugins.ts sourceOf); another one from when its address, sign-in or server changes.
  if (!cols('agent_plugins').includes('data_mark')) db.exec('ALTER TABLE agent_plugins ADD COLUMN data_mark TEXT')
  // Dictation's personal vocabulary (server/dictationTerms.ts, src/data/vocabulary.ts): terms with
  // their spoken variants (JSON), where each came from, and how often it was used. Tombstones keep
  // auto-added terms the user deleted from being added again.
  db.exec(`CREATE TABLE IF NOT EXISTS dictation_terms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    term TEXT NOT NULL,
    variants TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL,
    origin TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    use_count INTEGER NOT NULL DEFAULT 0
  )`)
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS dictation_terms_term ON dictation_terms (user_id, lower(term))')
  db.exec(`CREATE TABLE IF NOT EXISTS dictation_tombstones (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    term TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, term)
  )`)
  // What each account spent on paid models (server/agentSpend.ts), per provider, model and UTC day,
  // in millionths of a dollar. Kept apart from the threads, so deleting one forgets no spend.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_spend (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    day TEXT NOT NULL,
    micro INTEGER NOT NULL DEFAULT 0,
    calls INTEGER NOT NULL DEFAULT 0,
    unpriced INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, provider, day, model)
  )`)
  // The prepaid balance the account says a provider has: what it was, and what had been spent here by then.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_credit (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    balance INTEGER NOT NULL,
    spent INTEGER NOT NULL,
    unpriced INTEGER NOT NULL,
    low INTEGER,
    at INTEGER NOT NULL,
    PRIMARY KEY (user_id, provider)
  )`)
  // The monthly API credit the account says its Claude plan includes (server/includedCredit.ts), a row
  // from the first day of the period it was set or changed in; `ended` is set when it was turned off.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_included (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    from_day TEXT NOT NULL,
    amount INTEGER NOT NULL,
    renews INTEGER NOT NULL,
    outside INTEGER NOT NULL DEFAULT 0,
    ended INTEGER,
    PRIMARY KEY (user_id, provider, from_day)
  )`)
  // The ChatGPT plan's usage windows, as its backend last gave them with a reply.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_plan_usage (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    at INTEGER NOT NULL
  )`)
  // Bank accounts through Enable Banking (server/bank.ts), each account's own. The application id and
  // private key are in `integrations`; session ids, account names, balances and transactions are
  // encrypted here too, and no full account number is kept anywhere. In the clear: which bank, dates
  // (for retention), and whether a transaction is booked.
  db.exec(`CREATE TABLE IF NOT EXISTS bank_connections (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session TEXT NOT NULL,
    bank TEXT NOT NULL,
    country TEXT NOT NULL,
    psu_headers TEXT NOT NULL DEFAULT '[]',
    valid_until INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS bank_connections_user ON bank_connections (user_id)')
  db.exec(`CREATE TABLE IF NOT EXISTS bank_accounts (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL REFERENCES bank_connections(id) ON DELETE CASCADE,
    hash TEXT NOT NULL,
    data TEXT NOT NULL,
    agents INTEGER NOT NULL DEFAULT 0,
    balances TEXT,
    balances_at INTEGER,
    transactions_at INTEGER,
    covers_from TEXT,
    problem TEXT,
    failures INTEGER NOT NULL DEFAULT 0,
    blocked_until INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, hash)
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS bank_accounts_connection ON bank_accounts (connection_id)')
  db.exec(`CREATE TABLE IF NOT EXISTS bank_transactions (
    account_id TEXT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    day TEXT NOT NULL,
    booked INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (account_id, key)
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS bank_transactions_user ON bank_transactions (user_id, day)')
  // When each account was asked at its bank, for the daily budget of fetches without the user there.
  db.exec(`CREATE TABLE IF NOT EXISTS bank_fetches (
    account_id TEXT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    present INTEGER NOT NULL,
    at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS bank_fetches_account ON bank_fetches (account_id, kind, at)')
  // Consents on their way at a bank, by the hash of their state: single use, for one account and session, a few minutes.
  db.exec(`CREATE TABLE IF NOT EXISTS bank_auths (
    state TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session TEXT NOT NULL,
    data TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`)
  // Which models may see bank data, and how long transactions are kept. Outlives a disconnect: threads that read some keep their mark.
  db.exec(`CREATE TABLE IF NOT EXISTS bank_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    models TEXT,
    retention INTEGER
  )`)
  // A thread that has read bank data (server/agentBank.ts), and the models the user let run it anyway; a task whose runs did.
  if (!cols('agent_threads').includes('bank')) db.exec('ALTER TABLE agent_threads ADD COLUMN bank INTEGER NOT NULL DEFAULT 0')
  if (!cols('agent_threads').includes('bank_models')) db.exec('ALTER TABLE agent_threads ADD COLUMN bank_models TEXT')
  // When it was first marked: what was remembered since came from a conversation with bank data.
  if (!cols('agent_threads').includes('bank_at')) db.exec('ALTER TABLE agent_threads ADD COLUMN bank_at INTEGER')
  if (!cols('agent_tasks').includes('bank')) db.exec('ALTER TABLE agent_tasks ADD COLUMN bank INTEGER NOT NULL DEFAULT 0')
  migrateIdentities(db)
  key =Buffer.from(hkdfSync('sha256', secret(), 'mvlos', 'token-encryption', 32))
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now())
  const prepare = db.prepare.bind(db), exec = db.exec.bind(db)
  db.prepare = ((...args: Parameters<typeof prepare>) => {
    const statement = prepare(...args)
    const run = statement.run.bind(statement)
    statement.run = ((...values: Parameters<typeof run>) => { if (!rollbackOnly(args[0])) checkWrite(); return run(...values) }) as typeof run
    return statement
  }) as typeof prepare
  db.exec = ((sql: string) => { if (!rollbackOnly(sql)) checkWrite(); return exec(sql) }) as typeof exec
  return db
}

/**
 * Sign-in identities (server/auth.ts): which GitHub or Google account signs in as which account
 * here, by the provider's stable subject (GitHub's numeric id, Google's `sub`), never by an email
 * address. One per provider per account. Accounts from before Google sign-in all came from GitHub:
 * `users.github_id` stays (it is what admin rights hang on) and is copied in here.
 *
 * `users.github_id` used to be NOT NULL; an account made with Google has none, so the table is
 * rebuilt once without that constraint, the way SQLite documents it (foreign keys off for the copy,
 * so nothing that refers to users is cascaded away; ids, rows and columns stay as they were).
 */
/**
 * Gives tasks that ended before their end reason was kept the reason that can be told (once, when
 * the column is added; scripts/agents-tasks-check.ts runs it too): expired, a one-off that ran, a
 * repeating task whose last real run reported done (finished), else a neutral "ended" (it was
 * cancelled, or nothing says). Such tasks are not restarted: the user decides.
 */
export function backfillTaskEnds(db: DatabaseSync) {
  db.exec(`UPDATE agent_tasks SET ended_at = COALESCE(ended_at, updated_at), ended_reason = CASE
    WHEN status = 'expired' THEN 'expired'
    WHEN json_extract(schedule, '$.kind') = 'once' THEN 'one_off'
    WHEN (SELECT json_extract(r.verdict, '$.done') FROM agent_task_runs r WHERE r.task_id = agent_tasks.id AND r.status = 'succeeded' AND r.dry = 0 ORDER BY r.queued_at DESC LIMIT 1) = 1 THEN 'finished'
    ELSE 'ended' END
    WHERE status IN ('completed', 'expired') AND ended_reason IS NULL`)
}

function migrateIdentities(db: DatabaseSync) {
  const needed = () => !!(db.prepare('PRAGMA table_info(users)').all() as { name: string; notnull: number }[]).find((c) => c.name === 'github_id')?.notnull
  if (needed()) {
    // Another process starting at the same time (it shouldn't: one instance) waits rather than fails.
    db.exec('PRAGMA busy_timeout = 10000')
    db.exec('PRAGMA foreign_keys = OFF')
    try {
      // The write lock first, then everything is read and checked again inside it.
      db.exec('BEGIN IMMEDIATE')
      try {
        if (needed()) {
          const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get() as { sql: string }
          const relaxed = sql.replace(/github_id\s+INTEGER\s+NOT\s+NULL\s+UNIQUE/i, 'github_id INTEGER UNIQUE')
          const renamed = relaxed.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?users["`]?/i, 'CREATE TABLE users_rebuilt')
          if (relaxed === sql || renamed === relaxed) {
            console.error('users table: unexpected schema, accounts without GitHub stay unavailable')
          } else {
            const before = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n
            // References to users that were already broken (none are expected) don't stop the rebuild; new ones do.
            const orphans = () => (db.prepare('PRAGMA foreign_key_check').all() as { parent: string }[]).filter((r) => r.parent === 'users').length
            const orphansBefore = orphans()
            db.exec('DROP TABLE IF EXISTS users_rebuilt')
            db.exec(renamed)
            db.exec('INSERT INTO users_rebuilt SELECT * FROM users')
            const copied = (db.prepare('SELECT COUNT(*) AS n FROM users_rebuilt').get() as { n: number }).n
            if (copied !== before) throw new Error(`users rebuild copied ${copied} of ${before} rows`)
            db.exec('DROP TABLE users')
            db.exec('ALTER TABLE users_rebuilt RENAME TO users')
            const broken = orphans()
            if (broken > orphansBefore) throw new Error(`users rebuild left ${broken - orphansBefore} broken references`)
          }
        }
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    } finally {
      db.exec('PRAGMA foreign_keys = ON')
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS identities (
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    PRIMARY KEY (provider, subject),
    UNIQUE (user_id, provider)
  )`)
  db.exec("INSERT OR IGNORE INTO identities (provider, subject, user_id, created_at) SELECT 'github', CAST(github_id AS TEXT), id, created_at FROM users WHERE github_id IS NOT NULL")
}

export function encrypt(plain: string): string {
  database()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key!, iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.')
}

export function decrypt(sealed: string): string {
  database()
  const [v, iv, tag, body] = sealed.split('.')
  if (v !== 'v1') throw new Error('Unknown token format')
  const decipher = createDecipheriv('aes-256-gcm', key!, Buffer.from(iv, 'base64'))
  decipher.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8')
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/** An app-wide setting the admin changed (server/admin.ts), or null when it was never set. */
export function appSetting(name: string): string | null {
  const row = database().prepare('SELECT value FROM app_settings WHERE key = ?').get(name) as { value: string } | undefined
  return row?.value ?? null
}

export function setAppSetting(name: string, value: string) {
  database().prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(name, value)
}

const goneHandlers: ((userId: number) => void)[] = []

/** For modules that keep something per account in memory (caches, jobs): forget it when the account is deleted. */
export const onUserGone = (fn: (userId: number) => void) => void goneHandlers.push(fn)

/** Runs every onUserGone handler (server/users.ts, after deleting the account). */
export const userGone = (userId: number) => goneHandlers.forEach((fn) => fn(userId))

/**
 * The id for a new account: never one a deleted account had (SQLite reuses the highest rowid
 * after a delete), so nothing anyone kept about the old account can match the new one.
 */
export function nextUserId(): number {
  const { n } = database().prepare('SELECT MAX(id) AS n FROM users').get() as { n: number | null }
  const id = Math.max(n ?? 0, Number(appSetting('last_user_id') ?? 0)) + 1
  setAppSetting('last_user_id', String(id))
  return id
}

/** Opaque private identities; raw backend addresses/credentials never enter model context. */
export function privateDigest(value: string): string { database(); return createHmac('sha256', key!).update(value).digest('hex') }
