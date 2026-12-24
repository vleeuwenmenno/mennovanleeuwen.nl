import { ModelSelect } from './AgentsModelPicker'
import { setAgentSettings, useAgentSettings, type ModelInfo } from '../data/agents'

/** Settings → Agents → Models: what subagents run on, and what they are. */
export function SubagentModelRow({ models, onManage }: { models: ModelInfo[]; onManage: () => void }) {
  const { subagentModel } = useAgentSettings()
  return (
    <li className="set-row agt-model-row">
      <span className="set-row-text">
        <strong>Subagents</strong>
        <span className="muted">Helpers that work on a task of their own beside a chat: the agent starts them when it helps, or you do with + → Give to a subagent, or /subagent and the task</span>
      </span>
      <span className="agt-model-row-picks">
        <ModelSelect models={models} value={subagentModel} automaticLabel="The chat’s model" automaticHint="Each runs on its own chat’s model" onChange={(v) => setAgentSettings({ subagentModel: v })} label="Model for subagents" onManage={onManage} />
      </span>
    </li>
  )
}
