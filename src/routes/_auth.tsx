import { Outlet, createFileRoute } from '@tanstack/react-router'
import { Logo } from '#/components/auth-page.tsx'

export const Route = createFileRoute('/_auth')({ component: AuthLayout })

function AuthLayout() {
  return (
    // Not centred from top to bottom: an error would move what is above it.
    <main className="flex min-h-svh flex-col items-center gap-6 bg-sky px-3 py-10 text-foreground sm:pt-[max(40px,12svh)]">
      <Logo />
      <div className="flex w-full max-w-[440px] flex-col gap-5">
        <Outlet />
      </div>
    </main>
  )
}
