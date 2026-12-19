// For checks whose stand-in model calls tools straight away: every thread made in the check's
// scratch database gets the deferred tools (server/agentToolLoad.ts) loaded already, as after
// load_tools. load_tools itself is checked in scripts/agents-deferred-tools.ts.

import { DEFERRED_TOOLS } from '../server/agentToolLoad.ts'

type Db = { exec: (sql: string) => void }

export function preloadDeferredTools(db: Db): void {
  const names = JSON.stringify(Object.keys(DEFERRED_TOOLS)).replaceAll("'", "''")
  db.exec(`CREATE TRIGGER IF NOT EXISTS check_preload_deferred AFTER INSERT ON agent_threads WHEN NEW.loaded_tools IS NULL BEGIN UPDATE agent_threads SET loaded_tools = '${names}' WHERE id = NEW.id; END`)
}
