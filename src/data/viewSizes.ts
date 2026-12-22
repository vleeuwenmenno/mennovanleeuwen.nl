// The named viewport sizes an artifact is looked at in: the agent's browser (artifact_view,
// server/agentArtifactView.ts) and the size presets of the panel beside an Agents chat
// (src/apps/AgentsArtifactPanel.tsx). The server imports this: keep it in the Dockerfile's list.

/** `touch`: a phone or tablet (touch events, a coarse pointer). */
export const VIEW_SIZES: Record<string, { width: number; height: number; touch: boolean }> = {
  phone: { width: 390, height: 844, touch: true },
  'phone-landscape': { width: 844, height: 390, touch: true },
  tablet: { width: 820, height: 1180, touch: true },
  desktop: { width: 1440, height: 900, touch: false },
  square: { width: 1000, height: 1000, touch: false },
  ultrawide: { width: 2560, height: 1080, touch: false },
}
