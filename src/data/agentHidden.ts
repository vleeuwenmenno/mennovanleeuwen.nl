import { syncedModelSet } from './agentModelSetSync'

// The models hidden from the Agents app's pickers (Settings → Agents → Models → Shown models,
// src/apps/AgentsShownModels.tsx). What is hidden is stored, not what is shown, so new models show
// up by themselves. Merged model by model like the favourites (agentModelSet.ts). Display only:
// the server takes any model the account has.

const set = syncedModelSet('agents:hidden-models', 2000)
/** The hidden models (the same array until they change). */
export const hiddenNames = set.names
export const useHiddenNames = set.useNames
/** Hides these models, or shows them again. */
export const setHidden = set.put

// "Manage models" in a picker: the Models page scrolls to Shown models, whether it is open already
// or opens right after.
export const SHOWN_MODELS_EVENT = 'mvlos:agents-shown-models'
let asked = 0
export function showShownModels() {
  asked = Date.now()
  window.dispatchEvent(new Event(SHOWN_MODELS_EVENT))
}
/** Whether that was just asked for (asked once). */
export function takeShownModels(): boolean {
  const yes = Date.now() - asked < 2000
  asked = 0
  return yes
}
