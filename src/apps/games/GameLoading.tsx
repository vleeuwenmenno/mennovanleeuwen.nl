/** The wait for a big game's code. On a game's own page the page's loading screen lies over it, and
 * goes once this does (play.html). */
export function GameLoading({ name }: { name?: string }) {
  return (
    <div className="game game-loading" role="status">
      <p>{name ? `Loading ${name}` : 'Loading'}</p>
      <div className="game-loading-bar" aria-hidden />
    </div>
  )
}
