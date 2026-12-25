/** The generated face of a candidate. A background, because a browser shows a
 * broken `img` as such. Without it, the plain circle stays. */
export function CandidateAvatar({
  id,
  className = 'size-10',
}: {
  /** The candidate's id. */
  id: string
  className?: string
}) {
  return (
    <span
      // Another person never shows the previous face while theirs loads.
      key={id}
      aria-hidden
      data-slot="candidate-avatar"
      className={`shrink-0 rounded-full bg-peach bg-cover ${className}`}
      style={{ backgroundImage: `url(/api/avatar/${id})` }}
    />
  )
}
