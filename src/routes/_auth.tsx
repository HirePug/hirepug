import { Outlet, createFileRoute } from '@tanstack/react-router'
import { Logo } from '#/components/auth-page.tsx'

export const Route = createFileRoute('/_auth')({ component: AuthLayout })

function AuthLayout() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-sky px-3 py-10 text-foreground">
      <Logo />
      <div className="flex w-full max-w-[440px] flex-col gap-5">
        <Outlet />
      </div>
    </main>
  )
}
