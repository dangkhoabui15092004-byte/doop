import { navigate } from './lib/navigate'
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { EDITOR_CONNECT_PATH } from '../shared/editorConnect'
import { CLI_CONNECT_PATH } from '../shared/cliConnect'
import { DESKTOP_CONNECT_PATH } from '../shared/desktopConnect'
import { CODEX_SETUP_PATH } from './lib/codexConnection'
import { DESKTOP_HANDOFF_PATH, DESKTOP_SIGNIN_PATH } from './lib/desktopAuth'

const Home = lazy(() => import('./pages/Home').then((m) => ({ default: m.Home })))
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })))
const CanvasPage = lazy(() => import('./pages/CanvasPage').then((m) => ({ default: m.CanvasPage })))
const PrototypePage = lazy(() => import('./pages/PrototypePage').then((m) => ({ default: m.PrototypePage })))
import { AuthPage } from './pages/AuthPage'
const DesktopHandoff = lazy(() => import('./pages/DesktopHandoff').then((m) => ({ default: m.DesktopHandoff })))
const EditorConnect = lazy(() => import('./pages/EditorConnect').then((m) => ({ default: m.EditorConnect })))
const CliConnect = lazy(() => import('./pages/CliConnect').then((m) => ({ default: m.CliConnect })))
const DesktopSignIn = lazy(() => import('./pages/DesktopSignIn').then((m) => ({ default: m.DesktopSignIn })))
const DesktopConnect = lazy(() => import('./pages/DesktopConnect').then((m) => ({ default: m.DesktopConnect })))
const DesktopCodexSetup = lazy(() =>
  import('./pages/DesktopCodexSetup').then((m) => ({ default: m.DesktopCodexSetup })),
)
const OAuthConsent = lazy(() => import('./pages/OAuthConsent').then((m) => ({ default: m.OAuthConsent })))
const Admin = lazy(() => import('./pages/Admin').then((m) => ({ default: m.Admin })))
const Workspace = lazy(() => import('./pages/Workspace').then((m) => ({ default: m.Workspace })))
const DesktopTabs = lazy(() => import('./components/DesktopTabs').then((m) => ({ default: m.DesktopTabs })))
const LazyShellDragBar = lazy(() => import('./components/DesktopTabs').then((m) => ({ default: m.ShellDragBar })))
const WindowControls = lazy(() => import('./components/WindowControls').then((m) => ({ default: m.WindowControls })))
import { authClient } from './lib/auth'
import { useSignInRequired } from './lib/signInGate'
import { setName } from './lib/identity'
import { posthog, setSupportWidgetVisible, syncReplayForUser, suspendAnalyticsWhileImpersonating } from './lib/posthog'
import { useMe } from './lib/me'
import { Button } from './components/ui/button'
import { AuthScreen } from './components/ui/screen'
import { useWindowFrame } from './lib/windowFrame'
import { cn } from './lib/utils'
import { isDesktopShell } from './lib/shell'
import { SIGNUP_PARAM, parseSignupMethod } from '../shared/firstCanvas'
import { useT } from './lib/i18n'

/** Web browsers never render the desktop drag bar; avoid loading DesktopTabs
 *  (and its Radix ContextMenu / Floating UI dependencies) on the web. */
function ShellDragBar({ children }: { children?: ReactNode }) {
  if (!isDesktopShell()) return <>{children}</>
  return (
    <Suspense fallback={<>{children}</>}>
      <LazyShellDragBar>{children}</LazyShellDragBar>
    </Suspense>
  )
}

export { navigate }

/* A provider sign-in that created the account lands here carrying
   ?signup=<method> (shared/firstCanvas.ts); the email form reports its own
   signups at submit. Report it once the person is identified, then take the
   marker off the URL so a reload or a shared link cannot count it twice. */
function reportProviderSignup() {
  const url = new URL(location.href)
  const method = parseSignupMethod(url.searchParams.get(SIGNUP_PARAM))
  if (!url.searchParams.has(SIGNUP_PARAM)) return
  url.searchParams.delete(SIGNUP_PARAM)
  history.replaceState(history.state, '', url)
  if (method) posthog.capture('account_signed_up', { method })
}

export function App() {
  return (
    <Suspense fallback={<div className="fixed inset-0 bg-code" />}>
      <AppInner />
    </Suspense>
  )
}

function AppInner() {
  const [route, setRoute] = useState(location.pathname + location.search)
  const path = route.split('?')[0]!
  const { data: session, isPending } = authClient.useSession()
  // Better Auth marks signed-out refetches pending too. Only the first
  // lookup needs a loading screen; later checks must preserve the open form.
  const [sessionChecked, setSessionChecked] = useState(!isPending)
  if (!sessionChecked && !isPending) setSessionChecked(true)
  /* a signed-out guest on a share link asked for the sign-in form */
  const [guestAuth, setGuestAuth] = useState<'signin' | 'signup' | null>(null)
  const signInRequired = useSignInRequired()
  const me = useMe(session?.user.id)
  const identifiedUserId = useRef<string | null>(null)

  useEffect(() => {
    const onPop = () => setRoute(location.pathname + location.search)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  /* Reaching /admin mid "view as" — usually the Back button, since /admin
     stays in history when impersonation starts — can only mean "return to
     being the admin": the borrowed session has no admin access, so rendering
     the page would show its not-found screen. End the impersonation and
     arrive as the admin instead. */
  const canvasId = path.match(/^\/c\/([^/]+)/)?.[1]
  /* the support chat bubble stays off the editor, where it would cover the
     zoom bar; every other page keeps it */
  useEffect(() => setSupportWidgetVisible(!canvasId), [canvasId])

  const returningToAdmin = !!me?.impersonating && path.startsWith('/admin')
  useEffect(() => {
    if (!returningToAdmin) return
    import('./lib/api')
      .then(({ adminApi }) => adminApi.stopImpersonating())
      .then(() => location.assign('/admin'))
      .catch(() => location.assign('/'))
  }, [returningToAdmin])

  /* The session is the auth boundary: this covers both successful login and
     restoring an existing session after a page refresh. */
  useEffect(() => {
    const user = session?.user
    if (!user) {
      if (identifiedUserId.current) {
        posthog.reset()
        identifiedUserId.current = null
      }
      return
    }
    /* Wait for /api/me before identifying anyone. Impersonation swaps the
       session cookie, so `user` here is the person being VIEWED — identifying
       them would write an admin's support session into that customer's
       profile and replay timeline. Only /api/me can tell the two apart. */
    if (!me) return
    if (me.impersonating) {
      suspendAnalyticsWhileImpersonating()
      identifiedUserId.current = null
      return
    }

    if (identifiedUserId.current === user.id) return
    if (identifiedUserId.current) posthog.reset()
    posthog.identify(user.id, { email: user.email, name: user.name })
    syncReplayForUser(user.email)
    identifiedUserId.current = user.id
    reportProviderSignup()
  }, [session?.user, me])

  /* the account name is the identity shown on cursors and in the feed */
  useEffect(() => {
    if (session?.user?.name) setName(session.user.name)
  }, [session?.user?.name])

  /* the desktop tab strip is per-account state: restore this user's tabs,
     and clear the strip the moment the session goes away */
  useEffect(() => {
    if (!isPending && isDesktopShell()) {
      void import('./lib/desktop').then((m) => m.setTabsUser(session?.user?.id ?? null))
    }
  }, [isPending, session?.user?.id])

  const localAgentUser = !isPending && me && !me.impersonating ? session?.user.id : undefined
  useEffect(() => {
    if (!localAgentUser) return
    let cancelled = false
    let cleanup: (() => void) | undefined
    void import('./lib/localAgent').then(({ startLocalAgent }) => {
      if (cancelled) return
      cleanup = startLocalAgent(localAgentUser)
    })
    return () => {
      cancelled = true
      cleanup?.()
    }
  }, [localAgentUser])

  /* Render /c/<id>/proto immediately (guests + logged-in) without AuthScreen flash */
  const protoId = path.match(/^\/c\/([^/]+)\/proto\/?$/)?.[1]
  if (protoId && !signInRequired && !guestAuth)
    return (
      <ShellDragBar>
        <PrototypePage
          canvasId={protoId}
          key={protoId}
          guest={!session}
          onSignIn={() => {
            try {
              sessionStorage.setItem('doop:protoOpenComments', protoId)
            } catch {
              /* ignore storage errors */
            }
            setGuestAuth('signin')
          }}
          onEdit={
            session
              ? undefined
              : () => {
                  history.pushState(null, '', `/c/${protoId}`)
                  setGuestAuth('signin')
                }
          }
        />
      </ShellDragBar>
    )

  if (isPending && !sessionChecked) {
    /* On the root landing route, render AuthPage right away instead of a blank
       screen while /api/auth/get-session resolves, eliminating the 2-3s render
       delay on first paint; signed-in sessions transition cleanly once ready. */
    if (path === '/' || path === '/sign-in')
      return (
        <>
          <ShellDragBar />
          <AuthPage />
        </>
      )
    return (
      <>
        <ShellDragBar />
        <AuthScreen />
      </>
    )
  }
  /* the desktop app sent this browser here to begin a provider sign-in on
     its behalf (src/lib/desktopAuth.ts) — signed in or not, the page itself
     decides where to go next */
  if (path === DESKTOP_SIGNIN_PATH)
    return (
      <>
        <ShellDragBar />
        <DesktopSignIn signedIn={!!session} />
      </>
    )

  /* a provider sent the system browser back for a connection the desktop
     app started (shared/desktopConnect.ts) — the app finishes it under its
     own account, so this browser's session does not matter */
  if (path === DESKTOP_CONNECT_PATH)
    return (
      <>
        <ShellDragBar />
        <DesktopConnect />
      </>
    )

  /* signed out on a canvas link: the canvas itself, read-only, as long as
     the owner shared it by link (server: guestCanvasRole); a private one
     refuses the join and lands on the sign-in form below. The prototype
     player stays behind sign-in. */
  if (!session && canvasId && !path.includes('/proto') && !signInRequired && !guestAuth)
    return (
      <ShellDragBar>
        <CanvasPage
          canvasId={canvasId}
          key={canvasId}
          guest
          onSignUp={() => setGuestAuth('signup')}
          onSignIn={() => setGuestAuth('signin')}
        />
      </ShellDragBar>
    )

  /* signed out: every path lands on the sign-in form. The marketing site is
     a separate service (see server/marketing.ts) that owns `/` for
     visitors; share links (/c/…) and interrupted MCP OAuth redirects keep
     their URL so the deep link / resume logic survives the sign-in. */
  if (!session)
    return (
      <>
        <ShellDragBar />
        {guestAuth && canvasId && (
          <button
            type="button"
            onClick={() => {
              const backTo = `/c/${canvasId}/proto`
              history.replaceState(null, '', backTo)
              setRoute(backTo)
              setGuestAuth(null)
            }}
            className="fixed top-4 left-4 z-50 rounded-pill border border-line bg-surface px-3.5 py-1.5 text-xs font-medium text-ink shadow-pop transition-colors hover:bg-surface-2"
          >
            ← Quay lại màn demo
          </button>
        )}
        <AuthPage initialMode={guestAuth ?? undefined} />
      </>
    )

  /* /admin waits for /api/me: before it answers we can't tell an admin from
     a borrowed "view as" session, and rendering Admin in the latter flashes
     its not-found screen. Also blank while the effect above swaps the
     session back and reloads. */
  if (path.startsWith('/admin') && (!me || returningToAdmin)) return <div className="auth-page" />

  /* /c/<id>/proto: the prototype player, full page */
  const prototypeOf = path.match(/^\/c\/([^/]+)\/proto\/?$/)?.[1]
  const screen = prototypeOf ? (
    <PrototypePage canvasId={prototypeOf} key={prototypeOf} />
  ) : canvasId ? (
    <CanvasPage canvasId={canvasId} key={canvasId} />
  ) : path === CODEX_SETUP_PATH ? (
    <DesktopCodexSetup key={route} />
  ) : path === DESKTOP_HANDOFF_PATH ? (
    <DesktopHandoff />
  ) : path === EDITOR_CONNECT_PATH ? (
    <EditorConnect email={session.user.email} />
  ) : path === CLI_CONNECT_PATH ? (
    <CliConnect email={session.user.email} />
  ) : path === '/oauth/consent' ? (
    <OAuthConsent email={session.user.email} />
  ) : path.startsWith('/admin') ? (
    <Admin />
  ) : path.startsWith('/settings') ? (
    <Settings />
  ) : path.match(/^\/w\/([^/]+)/) ? (
    <Workspace workspaceId={path.match(/^\/w\/([^/]+)/)![1]!} key={path} />
  ) : (
    <Home />
  )
  const page = screen

  /* The banner is not decoration: an impersonated session looks exactly like
     being signed in as that person, and forgetting you are in one is how
     support tools cause incidents. */
  return me?.impersonating ? (
    <>
      <ImpersonationBanner name={session.user.name} />
      {/* --app-inset is the contract with fixed-position screens: the canvas
          workspace is `fixed inset-0` and ignores this padding, so it offsets
          itself by the same variable instead of hardcoding the banner height */}
      <div className="h-dvh overflow-auto pt-14 [--app-inset:56px] sm:pt-10 sm:[--app-inset:40px]">{page}</div>
    </>
  ) : isDesktopShell() ? (
    /* the desktop shell's tab strip uses the same --app-inset contract as
       the banner: fixed screens (the canvas workspace) offset themselves */
    <>
      <DesktopTabs path={path} />
      <div className="h-dvh overflow-auto pt-10 [--app-inset:40px]">{page}</div>
    </>
  ) : (
    page
  )
}

function ImpersonationBanner({ name }: { name: string }) {
  const t = useT()
  const [leaving, setLeaving] = useState(false)
  const customFrame = useWindowFrame((s) => s.custom)
  /* the banner is the top of the window while it shows, so on Windows it is
     also the drag handle and carries the caption buttons (windowFrame.ts).
     Both sides reserve the buttons' width, so the centred content never
     slides under them and a long name truncates instead. */
  return (
    <div
      data-tauri-drag-region
      className={cn(
        'fixed inset-x-0 top-0 z-900 flex min-h-14 items-center justify-between gap-2 border-b border-accent-ink px-2.5 py-[7px] text-[11.5px] leading-tight text-accent-ink backdrop-blur-[6px] [background:repeating-linear-gradient(-45deg,rgba(208,52,31,0.16)_0_10px,rgba(208,52,31,0.08)_10px_20px)] sm:h-10 sm:min-h-0 sm:justify-center sm:gap-4 sm:text-[13px]',
        customFrame && 'sm:px-36.5',
      )}
    >
      <span className="min-w-0 truncate">
        {t('auth.viewingAsBefore')} <strong>{name}</strong> {t('auth.viewingAsAfter')}
      </span>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0"
        disabled={leaving}
        onClick={() => {
          setLeaving(true)
          /* the cookie swaps back to the admin's own session; reload rather
             than reconcile every piece of per-user state in memory */
          import('./lib/api')
            .then(({ adminApi }) => adminApi.stopImpersonating())
            .then(() => location.assign('/admin'))
            .catch(() => location.assign('/'))
        }}
      >
        {leaving ? t('auth.leaving') : t('auth.stopViewing')}
      </Button>
      <WindowControls className="absolute inset-y-0 right-0" />
    </div>
  )
}
