import { useEffect, useState } from 'react'
import { canvasPages } from '../../shared/pages'
import { flowStartFrame } from '../../shared/prototype'
import { connect, disconnect } from '../lib/ws'
import { useStore } from '../lib/store'
import { navigate } from '../lib/navigate'
import { PrototypePlayer } from '../components/PrototypePlayer'
import { Button } from '../components/ui/button'
import { AuthCard, AuthCardText, AuthScreen } from '../components/ui/screen'
import { useT } from '@/lib/i18n'

/**
 * /c/<canvasId>/proto[?frame=<id>|?page=<id>] — the prototype player as a
 * page of its own, the link to hand to someone who should click through the
 * flow. It joins the canvas room like the editor (the server's canvas access
 * gate decides who gets in, and frames stay live) but draws no editor chrome.
 * Without a frame it opens on the page's flow start.
 */
export function PrototypePage({
  canvasId,
  guest = false,
  onEdit,
  onSignIn,
}: {
  canvasId: string
  guest?: boolean
  onEdit?: () => void
  onSignIn?: () => void
}) {
  const canvas = useStore((s) => s.canvas)
  const notFound = useStore((s) => s.canvasNotFound)
  /* read once: later navigations rewrite ?frame= as the flow moves on */
  const [query] = useState(() => new URLSearchParams(location.search))
  const [fallbackError, setFallbackError] = useState<string | null>(null)
  const t = useT()

  useEffect(() => {
    let cancelled = false
    connect(canvasId, guest)

    /* If corporate WiFi / in-app WebView blocks WebSocket (wss://), fall back
       to plain HTTPS after 1.5s so visitors never get stuck on a black screen. */
    const timer = window.setTimeout(async () => {
      if (cancelled || useStore.getState().canvas?.id === canvasId) return
      try {
        const res = await fetch(`/api/proto/${encodeURIComponent(canvasId)}`, { credentials: 'same-origin' })
        if (cancelled || useStore.getState().canvas?.id === canvasId) return
        if (res.status === 401 && guest) {
          useStore.getState().setSignInRequired(true)
          return
        }
        if (res.status === 404 || res.status === 403) {
          useStore.getState().setCanvasNotFound(true)
          return
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as {
          canvas: NonNullable<ReturnType<typeof useStore.getState>['canvas']>
          loadedPageIds?: string[]
        }
        if (cancelled || useStore.getState().canvas?.id === canvasId) return
        const s = useStore.getState()
        s.setCanvas(data.canvas, data.loadedPageIds ?? canvasPages(data.canvas).map((p) => p.id))
        s.setRole(data.canvas.role ?? 'view')
      } catch {
        if (!cancelled && useStore.getState().canvas?.id !== canvasId) {
          setFallbackError(
            'Không thể kết nối máy chủ. Nếu đang dùng WiFi công ty hoặc khung Zalo, hãy thử chuyển sang 4G/5G hoặc mở bằng Chrome / Safari.',
          )
        }
      }
    }, 1500)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      disconnect()
      useStore.getState().setCanvas(null)
      useStore.getState().setCanvasNotFound(false)
    }
  }, [canvasId, guest])

  if (notFound)
    return (
      <AuthScreen>
        <AuthCard title={t('panels.protoNotFound')} align="center">
          <AuthCardText>{t('panels.protoNotFoundText')}</AuthCardText>
          <Button className="self-center" onClick={() => navigate('/')}>
            {t('panels.protoBackToCanvases')}
          </Button>
        </AuthCard>
      </AuthScreen>
    )
  if (canvas?.id !== canvasId)
    return (
      <div
        className="fixed inset-0 grid place-items-center bg-code px-6 text-center text-white"
        aria-busy={!fallbackError}
      >
        <div className="flex max-w-xs flex-col items-center gap-3">
          {!fallbackError ? (
            <>
              <div className="size-7 animate-spin rounded-full border-2 border-white/25 border-t-white" />
              <div className="text-body font-medium text-white/85">Đang tải bản demo…</div>
            </>
          ) : (
            <>
              <div className="text-body font-semibold text-white">Không tải được bản demo</div>
              <div className="text-caption leading-relaxed text-white/75">{fallbackError}</div>
              <Button className="mt-1" onClick={() => location.reload()}>
                Thử tải lại
              </Button>
            </>
          )}
        </div>
      </div>
    )

  const requested = query.get('frame')
  const pageId = query.get('page') ?? canvasPages(canvas)[0]!.id
  const start = canvas.frames.find((f) => f.id === requested) ?? flowStartFrame(canvas, pageId)
  if (!start)
    return (
      <AuthScreen>
        <AuthCard title={t('panels.protoNothing')} align="center">
          <AuthCardText>{t('panels.protoNothingText')}</AuthCardText>
          <Button className="self-center" onClick={() => navigate(`/c/${canvasId}`)}>
            {t('panels.protoOpenCanvas')}
          </Button>
        </AuthCard>
      </AuthScreen>
    )
  return (
    <PrototypePlayer
      startFrameId={start.id}
      syncUrl
      guest={guest}
      onEdit={onEdit ?? (() => navigate(`/c/${canvasId}`))}
      onSignIn={onSignIn}
    />
  )
}
