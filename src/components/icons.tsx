import type { ComponentProps } from 'react'
import type { LocationType } from '#/lib/interviews.ts'

/** The icons of the redesign, drawn as it draws them. */
function icon(paths: React.ReactNode, strokeWidth = 1.8) {
  return function Icon({
    className = 'size-[18px]',
    ...props
  }: ComponentProps<'svg'>) {
    return (
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`shrink-0 ${className}`}
        {...props}
      >
        {paths}
      </svg>
    )
  }
}

export const HomeIcon = icon(<path d="M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z" />)
export const BellIcon = icon(
  <path d="M6 17V10.5a6 6 0 0 1 12 0V17l1.5 1.5h-15zM10 21.5h4" />,
)
export const JobsIcon = icon(
  <>
    <rect x="3" y="7" width="18" height="13" rx="2" />
    <path d="M9 7V4h6v3M3 13h18" />
  </>,
)
export const PeopleIcon = icon(
  <>
    <circle cx="9" cy="8" r="4" />
    <path d="M2 21c0-4 3-6 7-6s7 2 7 6M16 4.5a4 4 0 0 1 0 7M18.5 15.5c2.2.8 3.5 2.6 3.5 5.5" />
  </>,
)
export const CalendarIcon = icon(
  <>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M3 10.5h18M8 2.5V7M16 2.5V7" />
  </>,
)
export const ReportsIcon = icon(<path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />)
export const SettingsIcon = icon(
  <>
    <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
    <circle cx="16" cy="7" r="3" />
    <circle cx="8" cy="17" r="3" />
  </>,
)
export const UpDownIcon = icon(<path d="m8 9 4-4 4 4M8 15l4 4 4-4" />)
export const ChevronDownIcon = icon(<path d="m7 10 5 5 5-5" />)
export const BackIcon = icon(<path d="m14.5 6-6 6 6 6" />)
export const VideoIcon = icon(
  <>
    <rect x="2.5" y="6" width="13" height="12" rx="2.5" />
    <path d="m15.5 11 6-3.5v9l-6-3.5" />
  </>,
)
export const PhoneIcon = icon(
  <path d="M6.5 3.5h3l1.5 4.5-2 1.5a11 11 0 0 0 5.5 5.5l1.5-2 4.5 1.5v3a2 2 0 0 1-2.2 2C10.7 18.8 5.2 13.3 4.5 5.7a2 2 0 0 1 2-2.2z" />,
)
export const PlaceIcon = icon(
  <>
    <path d="M12 21.5s7-6.5 7-12a7 7 0 0 0-14 0c0 5.5 7 12 7 12z" />
    <circle cx="12" cy="9.5" r="2.5" />
  </>,
)
export const WarningIcon = icon(
  <path d="M12 4 2.5 20h19zM12 10v4.5M12 17.2v.1" />,
)
export const PlusIcon = icon(<path d="M12 5v14M5 12h14" />, 2.2)
export const CopyIcon = icon(
  <>
    <rect x="8" y="8" width="12" height="12" rx="2.5" />
    <path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" />
  </>,
  1.9,
)
export const UpIcon = icon(<path d="M12 19V5M6 11l6-6 6 6" />, 1.9)
export const DownIcon = icon(<path d="M12 5v14M6 13l6 6 6-6" />, 1.9)
export const DragIcon = icon(
  <path d="M9 6v.01M15 6v.01M9 12v.01M15 12v.01M9 18v.01M15 18v.01" />,
  2.6,
)
export const LockIcon = icon(
  <>
    <rect x="5" y="11" width="14" height="9" rx="2.5" />
    <path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
  </>,
  1.9,
)
export const SearchIcon = icon(
  <>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-4-4" />
  </>,
)
export const UploadIcon = icon(
  <path d="M12 16V5M7.5 9.5 12 5l4.5 4.5M4 20h16" />,
  1.9,
)
export const DownloadIcon = icon(
  <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M4 20h16" />,
)
const ArcIcon = icon(<path d="M12 3a9 9 0 1 0 9 9" />)
/** In the place of another icon, while what its button does goes on. */
export const WaitingIcon = () => (
  <ArcIcon className="size-[18px] animate-spin motion-reduce:animate-none" />
)
export const NextIcon = icon(<path d="M5 12h13M12.5 6.5 18 12l-5.5 5.5" />)
export const BulletListIcon = icon(
  <path d="M9 6h11M9 12h11M9 18h11M4.5 6v.01M4.5 12v.01M4.5 18v.01" />,
  1.9,
)
export const NumberedListIcon = icon(
  <path d="M10 6h10M10 12h10M10 18h10M4 4.5 5.5 4v5M4 14.5c.5-1 2.5-1 2.5.3S4 17 4 18.5h2.6" />,
  1.9,
)
export const BoldIcon = icon(
  <path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" />,
  1.9,
)
export const ItalicIcon = icon(<path d="M10 5h8M6 19h8M14 5l-4 14" />, 1.9)
export const LinkIcon = icon(
  <path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  1.9,
)

/** How people meet for an interview. */
export const placeIcons = {
  video: VideoIcon,
  phone: PhoneIcon,
  address: PlaceIcon,
} satisfies Record<LocationType, typeof VideoIcon>
