/* eslint-disable react-hooks/set-state-in-effect */
'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Link2, Unlink } from 'lucide-react'
import {
  attachStravaActivityToRace,
  attachStravaActivityToRaceLeg,
  isStravaConnected,
  listStravaActivitiesForRace,
  unlinkStravaFromRace,
  unlinkStravaFromRaceLeg,
} from '@/app/actions/strava'
import { toStravaUserMessage } from '@/lib/strava/errors'
import type { StravaRaceActivityPickItem } from '@/lib/strava/sync'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Caption } from '@/components/ui/typography'
import { formatDistance, formatDuration, cn } from '@/lib/utils'

type RaceStravaLinkPickerProps = {
  raceId: string
  /** When set, links to a triathlon leg instead of the race overall. */
  legId?: string
  linkedUrl?: string | null
  linkedName?: string | null
  onChanged?: () => void
  compact?: boolean
  /** Icon-only control for dense split rows. */
  iconOnly?: boolean
}

export function RaceStravaLinkPicker({
  raceId,
  legId,
  linkedUrl,
  linkedName,
  onChanged,
  compact = false,
  iconOnly = false,
}: RaceStravaLinkPickerProps) {
  const router = useRouter()
  const [connected, setConnected] = useState<boolean | null>(null)
  const [open, setOpen] = useState(false)
  const [detachOpen, setDetachOpen] = useState(false)
  const [items, setItems] = useState<StravaRaceActivityPickItem[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [attachingId, setAttachingId] = useState<string | null>(null)
  const [reclaimTarget, setReclaimTarget] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  useEffect(() => {
    let cancelled = false
    void isStravaConnected()
      .then((value) => {
        if (!cancelled) setConnected(value)
      })
      .catch(() => {
        if (!cancelled) setConnected(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    void listStravaActivitiesForRace(raceId, legId)
      .then((next) => {
        if (!cancelled) setItems(next)
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(
            toStravaUserMessage(err, 'Could not load Strava activities. Please try again.'),
          )
          setItems([])
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, raceId, legId])

  function handleAttach(activityId: string, reclaim = false) {
    if (reclaim) {
      setReclaimTarget(activityId)
      return
    }
    setAttachingId(activityId)
    startTransition(async () => {
      try {
        if (legId) {
          await attachStravaActivityToRaceLeg(legId, activityId)
        } else {
          await attachStravaActivityToRace(raceId, activityId)
        }
        setOpen(false)
        setReclaimTarget(null)
        router.refresh()
        onChanged?.()
      } catch (err) {
        setLoadError(toStravaUserMessage(err, 'Could not link that Strava activity.'))
      } finally {
        setAttachingId(null)
      }
    })
  }

  function confirmReclaimAttach() {
    if (!reclaimTarget) return
    const activityId = reclaimTarget
    setReclaimTarget(null)
    handleAttach(activityId, false)
  }

  function handleDetach() {
    startTransition(async () => {
      if (legId) {
        await unlinkStravaFromRaceLeg(legId)
      } else {
        await unlinkStravaFromRace(raceId)
      }
      setDetachOpen(false)
      router.refresh()
      onChanged?.()
    })
  }

  if (connected === false || connected === null) return null

  const pickerDialog = (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="z-[110] max-h-[min(85vh,32rem)] max-w-md gap-4 overflow-hidden p-0"
        overlayClassName="z-[110]"
      >
        <DialogHeader className="space-y-1 border-b border-border/50 px-5 py-4 pr-12">
          <DialogTitle>
            {linkedUrl ? 'Change Strava activity' : 'Link Strava activity'}
          </DialogTitle>
          <DialogDescription>
            Choose a same-day activity. Linking replaces distance, time, and
            heart-rate from that activity.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 pb-5">
          {loading ? (
            <Caption>Loading activities…</Caption>
          ) : loadError ? (
            <p className="text-sm text-destructive">{loadError}</p>
          ) : items.length === 0 ? (
            <Caption>No matching Strava activities found for this day.</Caption>
          ) : (
            items.map((item) => {
              const reclaimable = Boolean(item.reclaimableFromSelfLogged)
              const blockedElsewhere =
                item.linked && !item.linkedToThisTarget && !reclaimable
              const disabled = item.commute || blockedElsewhere || pending
              const meta = [
                item.startTimeLocal,
                item.distanceKm != null ? formatDistance(item.distanceKm) : null,
                formatDuration(item.durationMin),
                item.commute ? 'Commute' : null,
                reclaimable ? 'On self-logged · move to race' : null,
                blockedElsewhere ? 'Already linked' : null,
                item.linkedToThisTarget ? 'Current link' : null,
              ]
                .filter(Boolean)
                .join(' · ')

              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled || attachingId === item.id}
                  onClick={() => handleAttach(item.id, reclaimable)}
                  className={cn(
                    'flex w-full flex-col gap-0.5 rounded-[6px] border border-border/60 px-3 py-2.5 text-left transition',
                    disabled
                      ? 'cursor-not-allowed opacity-50'
                      : 'hover:border-[#FC4C02]/40 hover:bg-[#FC4C02]/5',
                  )}
                >
                  <span className="text-sm font-semibold text-foreground">
                    {item.name}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {item.type}
                    {meta ? ` · ${meta}` : ''}
                    {attachingId === item.id ? ' · Linking…' : ''}
                  </span>
                </button>
              )
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  )

  if (linkedUrl) {
    return (
      <>
        <div className={cn('flex flex-wrap items-center gap-2', compact && 'gap-1')}>
          {iconOnly ? (
            <a
              href={linkedUrl}
              target="_blank"
              rel="noreferrer"
              title={linkedName || 'View on Strava'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] text-[#FC4C02] transition hover:bg-[#FC4C02]/10"
            >
              <Link2 className="h-3.5 w-3.5" />
            </a>
          ) : (
            <a
              href={linkedUrl}
              target="_blank"
              rel="noreferrer"
              className="truncate text-xs font-medium text-[#FC4C02] hover:underline"
            >
              {linkedName || 'View on Strava'}
            </a>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              'text-[#FC4C02] hover:text-[#FC4C02]',
              iconOnly ? 'h-7 w-7 p-0' : 'h-7 gap-1 px-2',
            )}
            onClick={() => setOpen(true)}
            aria-label="Change Strava activity"
            title="Change"
          >
            <Link2 className="h-3 w-3" />
            {iconOnly ? null : 'Change'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              'text-muted-foreground',
              iconOnly ? 'h-7 w-7 p-0' : 'h-7 gap-1 px-2',
            )}
            onClick={() => setDetachOpen(true)}
            aria-label="Detach Strava"
            title="Detach"
          >
            <Unlink className="h-3 w-3" />
            {iconOnly ? null : 'Detach'}
          </Button>
        </div>
        {pickerDialog}
        <ConfirmDialog
          open={detachOpen}
          onOpenChange={setDetachOpen}
          title="Detach Strava activity?"
          description="Removes the Strava link and activity metrics from this race. Finish time and places are kept."
          confirmLabel="Detach"
          cancelLabel="Cancel"
          tone="default"
          pending={pending}
          onConfirm={handleDetach}
        />
        <ConfirmDialog
          open={Boolean(reclaimTarget)}
          onOpenChange={(next) => {
            if (!next) setReclaimTarget(null)
          }}
          title="Move Strava link to this race?"
          description="Removes the duplicate self-logged workout and attaches that Strava activity to this race instead."
          confirmLabel="Move to race"
          cancelLabel="Cancel"
          tone="default"
          pending={pending}
          onConfirm={confirmReclaimAttach}
        />
      </>
    )
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={cn(
          'text-[#FC4C02] hover:text-[#FC4C02]',
          iconOnly ? 'h-7 w-7 p-0' : cn('gap-1.5', compact && 'h-7 px-2'),
        )}
        onClick={() => setOpen(true)}
        aria-label="Link Strava"
        title="Link Strava"
      >
        <Link2 className={iconOnly ? 'h-3.5 w-3.5' : 'h-3.5 w-3.5'} />
        {iconOnly ? null : 'Link Strava'}
      </Button>

      {pickerDialog}

      <ConfirmDialog
        open={Boolean(reclaimTarget)}
        onOpenChange={(next) => {
          if (!next) setReclaimTarget(null)
        }}
        title="Move Strava link to this race?"
        description="Removes the duplicate self-logged workout and attaches that Strava activity to this race instead."
        confirmLabel="Move to race"
        cancelLabel="Cancel"
        tone="default"
        pending={pending}
        onConfirm={confirmReclaimAttach}
      />
    </>
  )
}
