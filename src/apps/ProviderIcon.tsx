import type { ModelGroup } from '../data/agentModelNames'
import { LOCAL_PATHS, LOGOS } from '../data/providerLogos'

// The mark of what a model runs on: in the model picker, the composer's pill, Settings → Agents →
// Models and the provider cards. One colour (currentColor), so every theme and accent works.
//
export function ProviderIcon({ group, size = 16 }: { group: ModelGroup; size?: number }) {
  return (
    <svg className="provider-icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden focusable="false">
      {group === 'local' ? (
        <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {LOCAL_PATHS.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
      ) : (
        <path d={LOGOS[group]} fill="currentColor" fillRule="evenodd" />
      )}
    </svg>
  )
}
