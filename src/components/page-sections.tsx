import { useHydrated } from '@tanstack/react-router'
import { PlayIcon } from 'lucide-react'
import { useState } from 'react'
import { initialsOf } from '#/components/initials.tsx'
import { pageSections, photoUrl } from '#/lib/page-sections.ts'
import type {
  GalleryImage,
  Perk,
  Person,
  SavedVideo,
  Section,
} from '#/lib/page-sections.ts'
import { readVideo } from '#/lib/video.ts'

/** The sections of a careers page or job page, each with its heading. */
export function PageSections({ sections }: { sections: Section[] }) {
  return sections.map((section) => (
    <section key={section.type} className="wrap-anywhere">
      <h2 className="text-2xl leading-tight font-bold tracking-[-0.02em]">
        {pageSections[section.type].heading}
      </h2>
      <div className="mt-5">{contentOf(section)}</div>
    </section>
  ))
}

function contentOf(section: Section) {
  switch (section.type) {
    case 'team':
      return <Team people={section.content} />
    case 'perks':
      return <Perks perks={section.content} />
    case 'gallery':
      return <Gallery images={section.content} />
    case 'video':
      // Another one starts as a picture again.
      return section.content.map((video) => (
        <Video key={video.address} {...video} />
      ))
  }
}

// The entries of these lists have no ids, and only change with the page.

const Team = ({ people }: { people: Person[] }) => (
  <ul className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
    {people.map(({ name, role, photo }, index) => (
      <li key={index} className="flex items-center gap-4">
        <Photo name={name} photo={photo} />
        <div className="grid min-w-0 gap-0.5">
          <p className="text-[17px] leading-snug font-semibold">{name}</p>
          {role && <p className="text-muted-foreground">{role}</p>}
        </div>
      </li>
    ))}
  </ul>
)

const Perks = ({ perks }: { perks: Perk[] }) => (
  <ul className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
    {perks.map(({ title, text }, index) => (
      <li key={index} className="grid content-start gap-1">
        <p className="text-[17px] leading-snug font-semibold">{title}</p>
        {text && (
          <p className="leading-normal whitespace-pre-line text-muted-foreground">
            {text}
          </p>
        )}
      </li>
    ))}
  </ul>
)

const Gallery = ({ images }: { images: GalleryImage[] }) => (
  <ul className="grid gap-4 sm:grid-cols-2">
    {images.map(({ photo, description }, index) => (
      <li key={index}>
        <img
          src={photoUrl(photo)}
          alt={description}
          width={800}
          height={600}
          loading="lazy"
          className="aspect-4/3 h-auto w-full rounded-2xl bg-muted object-cover"
        />
      </li>
    ))}
  </ul>
)

const focusPlayer = (player: HTMLIFrameElement | null) =>
  player?.focus({ preventScroll: true })

/** The preview image of a video. Nothing is asked of YouTube or Vimeo before it
 * is pressed. Without scripts it is a link to them. */
function Video({ address, photo }: SavedVideo) {
  const hydrated = useHydrated()
  const [isPlaying, setIsPlaying] = useState(false)
  const video = readVideo(address)
  if (!video) return null
  return (
    <div className="grid gap-2">
      {isPlaying ? (
        <iframe
          ref={focusPlayer}
          src={video.player}
          title="Video"
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
          allowFullScreen
          className="aspect-video w-full rounded-2xl bg-muted"
        />
      ) : (
        // The same element throughout, so that it keeps the focus.
        <a
          href={video.link}
          target="_blank"
          rel="noopener noreferrer"
          role={hydrated ? 'button' : undefined}
          onClick={(event) => {
            event.preventDefault()
            setIsPlaying(true)
          }}
          onKeyDown={(event) => {
            // Enter already counts as a click.
            if (event.key !== ' ') return
            event.preventDefault()
            setIsPlaying(true)
          }}
          className="group relative grid place-items-center overflow-hidden rounded-2xl bg-muted"
        >
          <img
            src={photoUrl(photo)}
            alt=""
            width={1280}
            height={720}
            loading="lazy"
            className="aspect-video h-auto w-full object-cover"
          />
          <span className="absolute flex h-12 items-center gap-2 rounded-full bg-background pr-[22px] pl-[18px] font-semibold text-foreground shadow-md group-hover:bg-muted">
            <PlayIcon aria-hidden className="size-[18px] fill-current" />
            Play video
          </span>
        </a>
      )}
      <p className="text-[15px] leading-[1.45] text-muted-foreground">
        Playing loads the video from {video.service}.
      </p>
    </div>
  )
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
