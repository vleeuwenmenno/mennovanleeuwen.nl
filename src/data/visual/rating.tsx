import { fmtRating, type Rating } from './spec.ts'

/** A rating as stars (max 5: full, half, empty) or a number with a small bar for other maxes. */
export function RatingView({ rating }: { rating: Rating }) {
  const label = `Rated ${fmtRating(rating.value)} out of ${fmtRating(rating.max)}`
  if (rating.max === 5) {
    const rounded = Math.round(rating.value * 2) / 2
    const full = Math.min(5, Math.floor(rounded))
    const half = rounded - full === 0.5 && full < 5
    return (
      <span className="vis-rating" role="img" aria-label={label}>
        <span className="vis-rating-stars" aria-hidden>
          {Array.from({ length: 5 }, (_, i) => (
            <span key={i} className={`vis-star ${i < full ? 'is-full' : i === full && half ? 'is-half' : 'is-empty'}`}>
              {i === full && half ? (
                <>
                  <span className="vis-star-empty">☆</span>
                  <span className="vis-star-half">★</span>
                </>
              ) : i < full ? (
                '★'
              ) : (
                '☆'
              )}
            </span>
          ))}
        </span>
      </span>
    )
  }
  const pct = Math.max(0, Math.min(100, (rating.value / rating.max) * 100))
  return (
    <span className="vis-rating vis-rating-bar-wrap" role="img" aria-label={label}>
      <span className="vis-rating-num" aria-hidden>
        {fmtRating(rating.value)}/{fmtRating(rating.max)}
      </span>
      <span className="vis-rating-track" aria-hidden>
        <span className="vis-rating-fill" style={{ width: `${pct}%` }} />
      </span>
    </span>
  )
}
