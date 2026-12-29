/** Switches a visual between its picture and a table of the same numbers; it goes last in the visual. */
export function TableToggle({ on, set, picture = 'Chart' }: { on: boolean; set: (on: boolean) => void; picture?: string }) {
  return (
    <button type="button" className="vis-chart-toggle" onClick={() => set(!on)} aria-pressed={on}>
      {on ? picture : 'Table'}
    </button>
  )
}
