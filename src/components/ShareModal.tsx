import { useEffect, useState } from 'react'
import type { ClientCanvas, WorkspaceSummary } from '../../shared/types'
import { toLinkAccess, type LinkAccess } from '../../shared/canvasRole'
import { navigate } from '../App'
import { api, ApiError, paywalledWorkspace, type CanvasMember } from '../lib/api'
import { PERSONAL_WORKSPACE } from './WorkspaceModals'
import { authClient } from '../lib/auth'
import { posthog } from '../lib/posthog'
import { Avatar } from './ui/avatar'
import { Button } from './ui/button'
import { IconButton } from './ui/icon-button'
import { BuildingIcon, CopyIcon, XIcon } from './ui/icons'
import { Input } from './ui/input'
import { PersonRow } from './ui/list'
import { Modal, ModalTitle } from './ui/modal'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { useT, type PlainMessageKey } from '@/lib/i18n'

type ShareableCanvas = Pick<
  ClientCanvas,
  'id' | 'name' | 'ownerId' | 'linkAccess' | 'memberIds' | 'workspaceId' | 'publishedAt' | 'description' | 'category'
>
type SharePatch = Partial<
  Pick<ShareableCanvas, 'linkAccess' | 'memberIds' | 'workspaceId' | 'publishedAt' | 'description' | 'category'>
>

/* What each share-link level grants, as the picker and the read-out say it. */
const LINK_ACCESS_LABELS: Record<LinkAccess, PlainMessageKey> = {
  none: 'panels.shareAccessNone',
  view: 'panels.shareAccessView',
  comment: 'panels.shareAccessComment',
  edit: 'panels.shareAccessEdit',
}

const LINK_ACCESS_SUMMARY: Record<LinkAccess, PlainMessageKey> = {
  none: 'panels.shareSummaryNone',
  view: 'panels.shareSummaryView',
  comment: 'panels.shareSummaryComment',
  edit: 'panels.shareSummaryEdit',
}

const LINK_ACCESS_ORDER: readonly LinkAccess[] = ['none', 'view', 'comment', 'edit']

/* One sharing surface for the canvas and dashboard. The caller owns canvas
   state; this component reports optimistic access changes back to it. */
export function ShareModal({
  canvas,
  onChange,
  onClose,
  onCopied,
}: {
  canvas: ShareableCanvas
  onChange: (patch: SharePatch) => void
  onClose: () => void
  onCopied: () => void
}) {
  const { data: session } = authClient.useSession()
  const meId = session?.user?.id
  const isOwner = !!canvas.ownerId && canvas.ownerId === meId
  const storedLinkAccess = toLinkAccess(canvas.linkAccess)
  const [people, setPeople] = useState<CanvasMember[] | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([])
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const t = useT()

  useEffect(() => {
    let active = true
    api
      .listMembers(canvas.id)
      .then((members) => active && setPeople(members))
      .catch(() => active && setPeople([]))
    api
      .listWorkspaces()
      .then((res) => active && setWorkspaces(res.workspaces))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [canvas.id])

  const workspace = canvas.workspaceId ? workspaces.find((w) => w.id === canvas.workspaceId) : undefined
  /* the workspace's admins keep its canvases to the team: no link, no gallery */
  const sharingOff = workspace?.linkSharing === 'off'
  const linkAccess = sharingOff ? 'none' : storedLinkAccess

  async function move(target: string) {
    if (busy) return
    const workspaceId = target || null
    setBusy(true)
    setError(null)
    try {
      await api.moveCanvas(canvas.id, workspaceId)
      posthog.capture('canvas_moved', { into: !!workspaceId })
      /* filed where sharing is off, the server made it private on the way in */
      const closes = workspaces.find((w) => w.id === workspaceId)?.linkSharing === 'off'
      onChange({
        workspaceId: workspaceId ?? undefined,
        ...(closes
          ? { linkAccess: undefined, publishedAt: undefined, description: undefined, category: undefined }
          : {}),
      })
    } catch (caught) {
      const walled = paywalledWorkspace(caught)
      setError(
        walled ??
          (caught instanceof ApiError
            ? String(caught.body.error ?? t('panels.shareMoveFailed'))
            : t('panels.shareMoveFailed')),
      )
    } finally {
      setBusy(false)
    }
  }

  async function invite() {
    const clean = email.trim()
    if (!clean || busy || people === null) return
    setBusy(true)
    setError(null)
    try {
      const member = await api.inviteMember(canvas.id, clean)
      setPeople((current) =>
        current?.some((person) => person.userId === member.userId) ? current : [...(current ?? []), member],
      )
      if (!canvas.memberIds?.includes(member.userId)) {
        onChange({ memberIds: [...(canvas.memberIds ?? []), member.userId] })
      }
      setEmail('')
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? String(caught.body.error ?? t('panels.shareInviteFailed'))
          : t('panels.shareInviteFailed'),
      )
    }
    setBusy(false)
  }

  async function remove(userId: string) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await api.removeMember(canvas.id, userId)
      setPeople((current) => current?.filter((person) => person.userId !== userId) ?? null)
      onChange({ memberIds: canvas.memberIds?.filter((id) => id !== userId) })
      if (userId === meId && !isOwner) navigate('/')
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? String(caught.body.error ?? t('panels.shareRemoveFailed'))
          : t('panels.shareRemoveFailed'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function setLink(next: LinkAccess) {
    if (busy || next === linkAccess) return
    setBusy(true)
    setError(null)
    try {
      await api.setLinkAccess(canvas.id, next)
      onChange({ linkAccess: next === 'none' ? undefined : next })
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? String(caught.body.error ?? t('panels.shareAccessFailed'))
          : t('panels.shareAccessFailed'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    setError(null)
    try {
      await navigator.clipboard.writeText(`${location.origin}/c/${canvas.id}/proto`)
      posthog.capture('canvas_link_shared')
      onCopied()
    } catch {
      setError(t('panels.shareCopyFailed'))
    }
  }

  return (
    <Modal size="sm" onClose={onClose}>
      <>
        <ModalTitle className="min-w-0">{t('panels.shareTitle', { name: canvas.name })}</ModalTitle>
        {isOwner && (
          <>
            <div className="mt-4 flex flex-col items-stretch gap-2 sm:flex-row">
              <Input
                variant="well"
                className="flex-1"
                autoFocus
                placeholder={t('panels.shareInvitePlaceholder')}
                value={email}
                disabled={busy}
                onChange={(event) => setEmail(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && invite()}
              />
              <Button
                variant="primary"
                className="justify-center"
                disabled={busy || people === null || !email.trim()}
                onClick={invite}
              >
                {t('panels.shareInvite')}
              </Button>
            </div>
          </>
        )}
        {error && <p className="mx-[2px] mt-2 text-label text-accent-ink">{error}</p>}
        <div className="mt-[14px] mb-1 flex max-h-[40vh] flex-col gap-[2px] overflow-y-auto">
          {(people ?? []).map((person) => (
            <PersonRow
              key={person.userId}
              className="px-[2px] py-1.5"
              avatar={<Avatar name={person.name} image={person.image} size={28} />}
              name={person.userId === meId ? t('panels.shareYou', { name: person.name }) : person.name}
              detail={person.email}
              trailing={
                person.owner ? (
                  <span className="text-label text-ink-faint">{t('panels.shareOwner')}</span>
                ) : isOwner || person.userId === meId ? (
                  <IconButton
                    variant="danger"
                    size="sm"
                    aria-label={
                      person.userId === meId ? t('panels.shareLeave') : t('panels.shareRemove', { name: person.name })
                    }
                    disabled={busy}
                    onClick={() => remove(person.userId)}
                  >
                    <XIcon width={14} height={14} />
                  </IconButton>
                ) : (
                  <span className="text-label text-ink-faint">{t('panels.shareCanEdit')}</span>
                )
              }
            />
          ))}
          {people === null && <p className="text-label text-ink-faint">{t('common.loading')}</p>}
          {canvas.workspaceId && (
            <PersonRow
              className="px-[2px] py-1.5"
              avatar={
                <span className="grid size-7 flex-none place-items-center rounded-full bg-paper-deep text-ink-soft">
                  <BuildingIcon width={14} height={14} aria-hidden />
                </span>
              }
              name={
                workspace ? t('panels.shareEveryoneIn', { name: workspace.name }) : t('panels.shareEveryoneInWorkspace')
              }
              detail={
                workspace
                  ? t('panels.sharePeople', { count: workspace.memberCount })
                  : t('panels.shareWorkspaceMembers')
              }
              trailing={<span className="text-label text-ink-faint">{t('panels.shareCanEdit')}</span>}
            />
          )}
        </div>
        {/* filing: a workspace canvas is open to the whole team, so the
            choice sits with the access controls rather than in a menu */}
        {isOwner && workspaces.length > 0 && (
          <div className="mt-2.5 flex flex-col gap-2 border-t border-line-soft pt-3.5 sm:flex-row sm:items-center">
            <span className="text-body font-medium text-ink">{t('panels.shareWorkspace')}</span>
            <Select
              value={canvas.workspaceId ?? PERSONAL_WORKSPACE}
              disabled={busy}
              onValueChange={(value) => void move(value === PERSONAL_WORKSPACE ? '' : value)}
            >
              <SelectTrigger className="sm:ml-auto sm:w-[240px]" aria-label={t('panels.shareWorkspaceAria')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={PERSONAL_WORKSPACE}>{t('panels.sharePersonal')}</SelectItem>
                {workspaces.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                    {w.active ? '' : ` ${t('panels.shareNeedsPlan')}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="mt-2.5 flex flex-col items-stretch justify-between gap-2.5 border-t border-line-soft pt-3.5 sm:flex-row sm:items-center">
          {isOwner ? (
            <div className="flex items-center gap-2">
              <span className="text-body font-medium text-ink">{t('panels.shareAnyoneCan')}</span>
              <Select
                value={linkAccess}
                disabled={busy || sharingOff}
                onValueChange={(value) => void setLink(toLinkAccess(value))}
              >
                <SelectTrigger
                  size="sm"
                  className="w-[132px]"
                  aria-label={t('panels.shareLinkAria')}
                  title={t('panels.shareLinkTitle')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LINK_ACCESS_ORDER.map((level) => (
                    <SelectItem key={level} value={level}>
                      {t(LINK_ACCESS_LABELS[level])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <span className="text-label text-ink-faint">{t(LINK_ACCESS_SUMMARY[linkAccess])}</span>
          )}
          <Button className="justify-center gap-2" onClick={copy}>
            <CopyIcon className="size-3.5" />
            {t('panels.shareCopyLink')}
          </Button>
        </div>
        {sharingOff && (
          <p className="mx-[2px] mt-2 text-label text-ink-faint">
            {t('panels.shareLinkSharingOff', { name: workspace.name })}
          </p>
        )}
      </>
    </Modal>
  )
}
