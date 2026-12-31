import { initialsOf } from '#/components/initials.tsx'
import { pageSections, photoUrl } from '#/lib/page-sections.ts'
import type { Section } from '#/lib/page-sections.ts'

/** The sections of a careers page or job page, each with its heading. */
export function PageSections({ sections }: { sections: Section[] }) {
  return sections.map((section) => (
    <section key={section.type} className="wrap-anywhere">
      <h2 className="text-2xl leading-tight font-bold tracking-[-0.02em]">
        {pageSections[section.type].heading}
      </h2>
      <ul className="mt-5 grid gap-x-8 gap-y-6 sm:grid-cols-2">
        {/* They have no ids, and only change with the page. */}
        {section.type === 'team'
          ? section.content.map(({ name, role, photo }, index) => (
              <li key={index} className="flex items-center gap-4">
                <Photo name={name} photo={photo} />
                <div className="grid min-w-0 gap-0.5">
                  <p className="text-[17px] leading-snug font-semibold">
                    {name}
                  </p>
                  {role && <p className="text-muted-foreground">{role}</p>}
                </div>
              </li>
            ))
          : section.content.map(({ title, text }, index) => (
              <li key={index} className="grid content-start gap-1">
                <p className="text-[17px] leading-snug font-semibold">
                  {title}
                </p>
                {text && (
                  <p className="leading-normal whitespace-pre-line text-muted-foreground">
                    {text}
                  </p>
                )}
              </li>
            ))}
      </ul>
    </section>
  ))
}

/** Someone's photo, cropped to a square, or their initials. The name stands beside it. */
export function Photo({
  name,
  photo,
  size = 'size-20 text-2xl',
}: {
  name: string
  photo: string | null
  /** Of the square, and of the initials in it. */
  size?: string
}) {
  return photo ? (
    <img
      src={photoUrl(photo)}
      alt=""
      width={80}
      height={80}
      loading="lazy"
      className={`shrink-0 rounded-2xl bg-muted object-cover ${size}`}
    />
  ) : (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-2xl bg-muted font-bold text-muted-foreground ${size}`}
    >
      {initialsOf(name)}
    </span>
  )
}
