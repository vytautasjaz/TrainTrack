"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  CalendarClock,
  Check,
  Clock,
  ExternalLink,
  Flame,
  Link2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Route,
  Share2,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { WorkoutStatus, WorkoutType } from "@prisma/client";
import { WorkoutSportIcon } from "@/components/plan/workout-sport-icon";
import { SelfAddedBadge } from "@/components/plan/self-added-badge";
import { RescheduleBadge } from "@/components/plan/reschedule-badge";
import { RescheduleWorkoutModal } from "@/components/plan/reschedule-workout-modal";
import { SwimWorkoutBuilder } from "@/components/swim-workout/swim-workout-builder";
import {
  StravaDetachButton,
  StravaLinkPicker,
} from "@/components/plan/strava-activity-picker";
import { AthleteWorkoutQuickActions } from "@/components/plan/athlete-workout-quick-actions";
import { EditPlanWorkoutButton } from "@/components/plan/edit-plan-workout-button";
import { StravaSyncedIndicator } from "@/components/plan/strava-synced-indicator";
import { deleteWorkout } from "@/app/actions/workouts";
import { invalidatePlanWorkoutDetailCache } from "@/lib/plan-workout-detail-prefetch";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusPill } from "@/components/ui/status-pill";
import { ActivityLapsWidget } from "@/components/activity/activity-laps-widget";
import { ActivityRouteMap } from "@/components/plan/activity-route-map";
import {
  WorkoutActualSparkline,
  workoutHasActualSparkline,
} from "@/components/plan/workout-actual-sparkline";
import { WorkoutStructureChart } from "@/components/workout-builder/workout-structure-chart";
import {
  detectIntervalsForWorkout,
  type DetectedIntervals,
} from "@/lib/strava/detect-intervals";
import { IncludeItemsSummary } from "@/components/workout-editor/include-items-summary";
import { StructureV2AthletePreview } from "@/components/plan/structure-v2-athlete-preview";
import type { PlanWorkoutDetail } from "@/lib/plan-workout";
import {
  athleteHasQuickLogActions,
  isStravaSynced,
  notifyWorkoutDeleted,
} from "@/lib/plan-workout";
import {
  hasStructureV2Content,
  isWorkoutStructureV2,
  parseStructureV2,
} from "@/lib/workout-builder/structure-compat";
import {
  approxMetricsFromTags,
  durationUnitFromTags,
  primaryMetricFromTags,
  secondaryMetricVisibleFromTags,
} from "@/lib/workout-approx-tags";
import {
  formatWorkoutCardDurationParts,
  getWorkoutCardSubtitle,
} from "@/lib/workout-card";
import { getWorkoutPlanMetrics } from "@/lib/workout-plan-metrics";
import {
  bikeKindFromTags,
  bikeKindLabel,
  bikePrimaryMetricFromTags,
} from "@/lib/bike-workout/defaults";
import { getSessionTypeLabel } from "@/lib/workout-builder/session-modes";
import {
  buildAthleteStructureDisplay,
  formatPhaseBlockDetail,
  type PhaseBlockDisplay,
} from "@/lib/workout-builder/athlete-structure-display";
import { hasIncludeItems, hasStructureContent } from "@/lib/workout-builder/utils";
import { hasSwimStructureContent } from "@/lib/swim-workout/calculations";
import { getSportEditorConfig } from "@/lib/workout-editor/types";
import { WORKOUT_TYPE_LABELS } from "@/lib/constants";
import { parseDateOnly } from "@/lib/dates";
import { formatPaceMinPerKm } from "@/lib/athlete-preferences";
import { cn } from "@/lib/utils";
import type { PlanColorMode } from "@/lib/plan-sport-filter";
import { useSessionLoadThresholds } from "@/components/plan/session-load-thresholds-context";
import {
  useSwimDistanceUnit,
  useUnitSystem,
} from "@/components/units/units-context";
import {
  stravaSyncedMetricSlots,
  type WorkoutResultMetricSlot,
} from "@/lib/workout-result-metrics";

const SPORT_ACCENT: Record<WorkoutType, string> = {
  RUN: "var(--color-sport-run)",
  BIKE: "var(--color-sport-bike)",
  SWIM: "var(--color-sport-swim)",
  STRENGTH: "var(--color-sport-strength)",
  HYROX: "var(--color-sport-hyrox)",
  TRIATHLON: "var(--color-sport-tri)",
  RECOVERY: "var(--color-sport-recovery)",
  REST: "var(--color-sport-rest)",
};

type HeroTone = "dark" | "light";

function formatWorkoutDate(dateKey: string) {
  return parseDateOnly(dateKey).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function splitDistanceDisplay(distance: string): {
  value: string;
  unit: string;
} {
  const trimmed = distance.trim();
  const match = trimmed.match(/^(.+?)\s+(km|m)$/i);
  if (match) {
    return { value: match[1]!, unit: match[2]!.toLowerCase() };
  }
  return { value: trimmed, unit: "" };
}

function blockSubtitle(block: PhaseBlockDisplay) {
  return formatPhaseBlockDetail(block);
}

function isHardIntensity(label: string | null): boolean {
  if (!label) return false;
  return /hard|vo2|threshold|race|interval/i.test(label);
}

/** Clock-style elapsed from planned/actual minutes (e.g. 49.2 → 49:12). */
function formatResultClock(minutes: number): string {
  const totalSecs = Math.max(0, Math.round(minutes * 60));
  const h = Math.floor(totalSecs / 3600);
  const m = Math.floor((totalSecs % 3600) / 60);
  const s = totalSecs % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function resultThirdMetric(workout: PlanWorkoutDetail): {
  value: string;
  unit: string;
  label: string;
} | null {
  const distanceKm = workout.result?.actualDistance;
  const durationMin = workout.result?.actualDuration;
  if (
    distanceKm == null ||
    distanceKm <= 0 ||
    durationMin == null ||
    durationMin <= 0
  ) {
    return null;
  }

  if (workout.type === WorkoutType.BIKE) {
    const hours = durationMin / 60;
    const kph = distanceKm / hours;
    if (!Number.isFinite(kph) || kph <= 0) return null;
    return {
      value: kph >= 10 ? kph.toFixed(1) : kph.toFixed(2),
      unit: "km/h",
      label: "Avg speed",
    };
  }

  if (workout.type === WorkoutType.SWIM) {
    const pace100 = formatPaceMinPerKm(durationMin / (distanceKm * 10));
    if (!pace100) return null;
    return { value: pace100, unit: "/100m", label: "Avg pace" };
  }

  if (
    workout.type === WorkoutType.RUN ||
    workout.type === WorkoutType.TRIATHLON ||
    workout.type === WorkoutType.HYROX
  ) {
    const pace = formatPaceMinPerKm(durationMin / distanceKm);
    if (!pace) return null;
    return {
      value: pace,
      unit: "/km",
      label: "Avg pace",
    };
  }

  return null;
}

function HeroMetricColumn({
  label,
  value,
  unit,
  approximate,
  planned,
  icon,
  tone = "dark",
  dense = false,
  className,
}: {
  label: string;
  value: string | null;
  unit?: string | null;
  approximate?: boolean;
  planned?: string | null;
  icon?: ReactNode;
  tone?: HeroTone;
  dense?: boolean;
  className?: string;
}) {
  const dark = tone === "dark";
  return (
    <div
      className={cn(
        "flex min-w-0 flex-[1_1_0%] flex-col items-center overflow-hidden px-1.5 text-center",
        className,
      )}
    >
      <div
        className={cn(
          "inline-flex h-4 shrink-0 items-center justify-center gap-1",
          dark ? "text-white/50" : "text-[var(--tt-ink-soft)]",
        )}
      >
        {icon}
        <span className="text-[10px] font-bold uppercase tracking-wide">
          {label}
        </span>
      </div>
      <div className="mt-1.5 flex h-9 w-full shrink-0 items-center justify-center gap-0.5">
        {approximate && value ? (
          <span
            className={cn(
              "text-sm font-semibold leading-none",
              dark ? "text-white/40" : "text-[var(--tt-ink-faint)]",
            )}
          >
            ~
          </span>
        ) : null}
        <span
          className={cn(
            "max-w-full truncate font-bold leading-none tracking-tight tabular-nums",
            dense ? "text-[17px]" : "text-[22px]",
            dark
              ? value
                ? "text-white"
                : "text-white/25"
              : value
                ? "text-[var(--tt-ink)]"
                : "text-[var(--tt-line-strong)]",
          )}
        >
          {value || "—"}
        </span>
        {unit ? (
          <span
            className={cn(
              "text-[12px] font-semibold leading-none tracking-tight",
              dark ? "text-white/90" : "text-[var(--tt-ink)]",
            )}
          >
            {unit}
          </span>
        ) : null}
      </div>
      {planned ? (
        <p
          className={cn(
            "mt-0.5 text-[11px] font-medium tabular-nums",
            dark ? "text-white/40" : "text-[var(--tt-ink-faint)]",
          )}
        >
          / {planned}
        </p>
      ) : null}
    </div>
  );
}

function metricDividerClass(tone: HeroTone) {
  return tone === "dark"
    ? "w-px shrink-0 self-stretch bg-white/15"
    : "w-px shrink-0 self-stretch bg-[var(--tt-line)]";
}

function metricRowClass({
  tone,
  compactHero,
  extra = false,
  flushTop = false,
}: {
  tone: HeroTone;
  compactHero: boolean;
  extra?: boolean;
  flushTop?: boolean;
}) {
  const dark = tone === "dark";
  return cn(
    "flex min-w-0 items-stretch overflow-hidden",
    flushTop
      ? "mt-0"
      : extra
        ? compactHero
          ? "mt-2"
          : "mt-3"
        : compactHero
          ? "mt-3"
          : "mt-5",
    !dark && "border-y border-[var(--tt-line)] py-2.5",
    extra && !dark && "border-t-0",
  );
}

function StructureRow({
  block,
  compactHero = false,
}: {
  block: PhaseBlockDisplay;
  compactHero?: boolean;
}) {
  const subtitle = blockSubtitle(block);
  const multiline = Boolean(subtitle && subtitle.includes("\n"));
  const isSectionHeader = !subtitle && !block.notes && !block.recoveryNote;
  const durationLabel = block.durationLabel
    ? block.durationApproximate
      ? block.durationLabel
      : block.durationLabel.replace(/^~/, "")
    : null;

  return (
    <div
      className={cn(
        "flex items-start gap-3 transition-colors hover:bg-[var(--tt-sidebar)]/80",
        isSectionHeader ? "pb-1 pt-3.5" : "py-3.5",
        compactHero ? "px-2.5" : "px-5",
      )}
    >
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "text-[14px] font-semibold text-[var(--tt-ink)]",
            isSectionHeader
              ? "text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]"
              : "truncate",
          )}
        >
          {block.title}
        </p>
        {subtitle ? (
          <p
            className={cn(
              "mt-0.5 text-[12px] text-[var(--tt-ink-soft)]",
              multiline
                ? "whitespace-pre-wrap leading-relaxed"
                : "truncate",
            )}
          >
            {subtitle}
          </p>
        ) : null}
        {block.recoveryNote && !block.intervalPreview?.recovery ? (
          <p className="mt-0.5 truncate text-[12px] text-[var(--tt-ink-faint)]">
            {block.recoveryNote}
          </p>
        ) : null}
        {block.notes ? (
          <p className="mt-0.5 whitespace-pre-wrap text-[12px] leading-snug text-[var(--tt-ink-faint)]">
            {block.notes}
          </p>
        ) : null}
      </div>
      {durationLabel && !isSectionHeader ? (
        <span className="shrink-0 pt-0.5 text-[12px] font-semibold tabular-nums text-[var(--tt-ink-soft)]">
          {durationLabel}
        </span>
      ) : null}
    </div>
  );
}

function plannedSectionKeyFromTitle(
  title: string,
): "warmup" | "mainSet" | "cooldown" {
  const t = title.toLowerCase();
  if (/\bwarm|\bwu\b/.test(t)) return "warmup";
  if (/\bcool|\bcd\b/.test(t)) return "cooldown";
  return "mainSet";
}

/** Prefer real WU / Main / CD buckets; fall back to title heuristics for flat builders. */
function plannedDetailSections(
  structureDisplay: NonNullable<
    ReturnType<typeof buildAthleteStructureDisplay>
  >,
) {
  if (structureDisplay.sections.length >= 2) {
    return structureDisplay.sections;
  }

  const buckets: Record<
    "warmup" | "mainSet" | "cooldown",
    PhaseBlockDisplay[]
  > = {
    warmup: [],
    mainSet: [],
    cooldown: [],
  };
  for (const block of structureDisplay.blocks) {
    buckets[plannedSectionKeyFromTitle(block.title)].push(block);
  }
  const order = ["warmup", "mainSet", "cooldown"] as const;
  return order
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({
      section: key,
      label: key === "warmup" ? "Warm-up" : key === "cooldown" ? "Cool-down" : "Main Set",
      blocks: buckets[key],
      durationMin: 0,
    }));
}

function sectionChipSummary(blocks: PhaseBlockDisplay[]): string {
  return blocks
    .map((block) => {
      if (block.intervalPreview) {
        return `${block.intervalPreview.reps} x ${block.intervalPreview.work}`;
      }
      return block.primary;
    })
    .filter(Boolean)
    .join(" · ");
}

function mainHighlightFromBlocks(blocks: PhaseBlockDisplay[]): {
  title: string;
  pace: string | null;
} | null {
  const featured =
    blocks.find((block) => block.intervalPreview) ?? blocks[0] ?? null;
  if (!featured) return null;
  if (featured.intervalPreview) {
    return {
      title: `${featured.intervalPreview.reps} x ${featured.intervalPreview.work}`,
      pace: featured.paceLabel ? `@ ${featured.paceLabel}` : null,
    };
  }
  const pace = featured.paceLabel
    ? `@ ${featured.paceLabel}`
    : featured.zoneLabel
      ? `@ ${featured.zoneLabel}`
      : null;
  return { title: featured.primary || featured.title, pace };
}

/** Mockup-style planned card: chart → main pill → distance/time → WU | INT | CD. */
function PlannedBuilderSplit({
  structure,
  structureDisplay,
  durationMinutes,
  sportColor,
  plannedDistance,
  plannedTime,
}: {
  structure: NonNullable<PlanWorkoutDetail["structure"]>;
  structureDisplay: NonNullable<
    ReturnType<typeof buildAthleteStructureDisplay>
  >;
  durationMinutes?: number;
  sportColor: string;
  plannedDistance?: string | null;
  plannedTime?: string | null;
}) {
  const sections = plannedDetailSections(structureDisplay);
  const mainBlocks =
    sections.find((section) => section.section === "mainSet")?.blocks ?? [];
  const highlight = mainHighlightFromBlocks(mainBlocks);
  const phaseChips = (
    [
      {
        key: "warmup" as const,
        label: "WU",
        summary: sectionChipSummary(
          sections.find((s) => s.section === "warmup")?.blocks ?? [],
        ),
      },
      {
        key: "mainSet" as const,
        label: "INT",
        summary: sectionChipSummary(mainBlocks),
      },
      {
        key: "cooldown" as const,
        label: "CD",
        summary: sectionChipSummary(
          sections.find((s) => s.section === "cooldown")?.blocks ?? [],
        ),
      },
    ] as const
  ).filter((chip) => chip.summary);

  const distanceLabel =
    plannedDistance ??
    structureDisplay.metrics.find((m) => m.label === "Distance")?.value ??
    null;
  const timeLabel =
    plannedTime ??
    structureDisplay.metrics.find((m) => m.label === "Time")?.value ??
    null;

  return (
    <div className="overflow-hidden rounded-[12px] border border-[var(--tt-line,#ebebeb)] bg-white">
      <div className="px-3 pt-3">
        {/* Default intensity colors — sport-tone + CSS-var opacity was washing to gray. */}
        <WorkoutStructureChart
          structure={structure}
          durationMinutes={durationMinutes}
          size="md"
          showCaption={false}
          emphasizeMain
          tone="default"
        />
      </div>

      {highlight ? (
        <div
          className="mx-3 mt-3 rounded-[10px] px-3.5 py-2.5"
          style={{
            background: `color-mix(in srgb, ${sportColor} 12%, white)`,
          }}
        >
          <p
            className="text-[18px] font-extrabold leading-tight tracking-tight tabular-nums"
            style={{ color: sportColor }}
          >
            {highlight.title}
          </p>
          {highlight.pace ? (
            <p
              className="mt-0.5 text-[13px] font-semibold tabular-nums"
              style={{
                color: `color-mix(in srgb, ${sportColor} 72%, #111)`,
              }}
            >
              {highlight.pace}
            </p>
          ) : null}
        </div>
      ) : null}

      {distanceLabel || timeLabel ? (
        <div className="mx-3 mt-3 flex items-center gap-0 border-y border-[var(--tt-line,#ebebeb)]">
          {distanceLabel ? (
            <div className="flex min-w-0 flex-1 items-center gap-2 py-2.5 pr-3">
              <Route
                className="h-4 w-4 shrink-0 text-[var(--tt-ink-soft)]"
                strokeWidth={1.75}
              />
              <span className="truncate text-[15px] font-bold tabular-nums text-[var(--tt-ink)]">
                {distanceLabel}
              </span>
            </div>
          ) : null}
          {distanceLabel && timeLabel ? (
            <div className="h-5 w-px shrink-0 bg-[var(--tt-line,#ebebeb)]" />
          ) : null}
          {timeLabel ? (
            <div className="flex min-w-0 flex-1 items-center gap-2 py-2.5 pl-3">
              <Clock
                className="h-4 w-4 shrink-0 text-[var(--tt-ink-soft)]"
                strokeWidth={1.75}
              />
              <span className="truncate text-[15px] font-bold tabular-nums text-[var(--tt-ink)]">
                {timeLabel}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      {phaseChips.length > 0 ? (
        <div
          className={cn(
            "grid divide-x divide-[var(--tt-line,#ebebeb)]",
            phaseChips.length === 1
              ? "grid-cols-1"
              : phaseChips.length === 2
                ? "grid-cols-2"
                : "grid-cols-3",
          )}
        >
          {phaseChips.map((chip) => (
            <div key={chip.key} className="min-w-0 px-3 py-2.5 text-center">
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--tt-ink-faint)]">
                {chip.label}
              </p>
              <p className="mt-0.5 truncate text-[12px] font-semibold tabular-nums text-[var(--tt-ink)]">
                {chip.summary}
              </p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const ACTUAL_CHIP_SHORT: Record<string, string> = {
  "Avg HR": "HR",
  "Max HR": "Max HR",
  "Elev gain": "Elev",
  "Avg power": "Power",
  "Avg pace": "Pace",
  "Avg speed": "Speed",
  Cadence: "Cad",
  Calories: "Cal",
  TSS: "TSS",
};

const ACTUAL_ACCENT = "var(--tt-good, #16a34a)";

function formatActualChipSummary(slot: WorkoutResultMetricSlot): string {
  return slot.unit ? `${slot.value} ${slot.unit}` : slot.value;
}

function intervalDoneHighlight(detected: DetectedIntervals): {
  title: string;
  subtitle: string | null;
} {
  const ofPlan =
    detected.plannedReps != null
      ? `${detected.completedReps} of ${detected.plannedReps}`
      : `${detected.completedReps} done`;
  return {
    title: ofPlan,
    subtitle: detected.paceLine
      ? `avg ${detected.paceLine.replace(/\s*avg$/i, "").trim()}`
      : "work intervals",
  };
}

/** Clear per-rep table: # · time · pace — replaces the dense times dump. */
function IntervalRepsTable({
  detected,
}: {
  detected: DetectedIntervals;
}) {
  const paceHeader =
    detected.reps[0]?.paceUnit?.includes("km/h") ||
    detected.reps[0]?.paceUnit === "mph"
      ? "Speed"
      : "Pace";
  const showHr = detected.reps.some((rep) => rep.avgHr != null && rep.avgHr > 0);

  return (
    <div className="mt-2 overflow-hidden rounded-[10px] border border-[var(--tt-line,#ebebeb)]">
      <div className="flex items-baseline justify-between gap-2 border-b border-[var(--tt-line,#ebebeb)] px-2.5 py-1">
        <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--tt-ink-faint)]">
          Work
          {detected.plannedReps != null
            ? ` · ${detected.completedReps}/${detected.plannedReps}`
            : ` · ${detected.completedReps}`}
        </p>
        <p className="text-[10px] text-[var(--tt-ink-faint)]">
          {detected.source === "laps" ? "laps" : "est."}
        </p>
      </div>
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="text-[9px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
            <th className="w-7 px-2.5 py-0.5 font-semibold">#</th>
            <th className="px-1.5 py-0.5 font-semibold">Time</th>
            <th className="px-1.5 py-0.5 text-right font-semibold">{paceHeader}</th>
            {showHr ? (
              <th className="px-2.5 py-0.5 text-right font-semibold">HR</th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {detected.reps.map((rep) => (
            <tr
              key={rep.index}
              className="border-t border-[var(--tt-line,#ebebeb)]/70"
            >
              <td className="px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--tt-ink-faint)]">
                {rep.index}
              </td>
              <td className="px-1.5 py-0.5 text-[12px] font-bold tabular-nums text-[var(--tt-ink)]">
                {rep.timeLabel}
              </td>
              <td className="px-1.5 py-0.5 text-right text-[12px] font-semibold tabular-nums text-[var(--tt-ink)]">
                {rep.paceValue !== "—" ? (
                  <>
                    {rep.paceValue}
                    <span className="ml-0.5 text-[10px] font-medium text-[var(--tt-ink-soft)]">
                      {rep.paceUnit}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </td>
              {showHr ? (
                <td className="px-2.5 py-0.5 text-right text-[12px] font-semibold tabular-nums text-[var(--tt-ink)]">
                  {rep.avgHr != null && rep.avgHr > 0 ? (
                    <>
                      {Math.round(rep.avgHr)}
                      <span className="ml-0.5 text-[10px] font-medium text-[var(--tt-ink-soft)]">
                        bpm
                      </span>
                    </>
                  ) : (
                    "—"
                  )}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CompareMetricCell({
  icon,
  actual,
  planned,
}: {
  icon: ReactNode;
  actual: string | null;
  planned: string | null;
}) {
  if (!actual && !planned) return null;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 py-2.5">
      <span className="shrink-0 text-[var(--tt-ink-soft)]">{icon}</span>
      <div className="min-w-0">
        {actual ? (
          <p className="truncate text-[15px] font-bold tabular-nums text-[var(--tt-ink)]">
            {actual}
          </p>
        ) : null}
        {planned ? (
          <p className="mt-0.5 truncate text-[11px] font-medium tabular-nums text-[var(--tt-ink-faint)]">
            {actual ? `plan ${planned}` : planned}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * One card: planned structure + how it was executed (sparkline, actual metrics).
 */
function SessionCompareCard({
  structure,
  structureDisplay,
  durationMinutes,
  plannedDistance,
  plannedTime,
  workout,
  actualHighlight,
  actualDistance,
  actualTime,
  actualChips,
  detectedIntervals,
}: {
  structure: NonNullable<PlanWorkoutDetail["structure"]>;
  structureDisplay: NonNullable<
    ReturnType<typeof buildAthleteStructureDisplay>
  >;
  durationMinutes?: number;
  plannedDistance?: string | null;
  plannedTime?: string | null;
  workout: PlanWorkoutDetail;
  actualHighlight: { title: string; subtitle: string | null } | null;
  actualDistance: string | null;
  actualTime: string | null;
  actualChips: WorkoutResultMetricSlot[];
  detectedIntervals: DetectedIntervals | null;
}) {
  const sections = plannedDetailSections(structureDisplay);
  const mainBlocks =
    sections.find((section) => section.section === "mainSet")?.blocks ?? [];
  const planHighlight = mainHighlightFromBlocks(mainBlocks);
  const phaseChips = (
    [
      {
        key: "warmup" as const,
        label: "WU",
        summary: sectionChipSummary(
          sections.find((s) => s.section === "warmup")?.blocks ?? [],
        ),
      },
      {
        key: "mainSet" as const,
        label: "INT",
        summary: sectionChipSummary(mainBlocks),
      },
      {
        key: "cooldown" as const,
        label: "CD",
        summary: sectionChipSummary(
          sections.find((s) => s.section === "cooldown")?.blocks ?? [],
        ),
      },
    ] as const
  ).filter((chip) => chip.summary);

  const planDistance =
    plannedDistance ??
    structureDisplay.metrics.find((m) => m.label === "Distance")?.value ??
    null;
  const planTime =
    plannedTime ??
    structureDisplay.metrics.find((m) => m.label === "Time")?.value ??
    null;

  const hasSpark = workoutHasActualSparkline(workout);
  const doneChips = actualChips.slice(0, 3).map((slot) => ({
    key: slot.label,
    label: ACTUAL_CHIP_SHORT[slot.label] ?? slot.label,
    summary: formatActualChipSummary(slot),
  }));

  const showDistTime =
    Boolean(actualDistance || planDistance) ||
    Boolean(actualTime || planTime);

  const doneHighlight = detectedIntervals
    ? intervalDoneHighlight(detectedIntervals)
    : actualHighlight;

  return (
    <div className="min-w-0">
      <div>
        {hasSpark ? (
          <>
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--tt-ink-faint)]">
              Effort
            </p>
            <WorkoutActualSparkline workout={workout} size="lg" />
          </>
        ) : (
          <>
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--tt-ink-faint)]">
              Plan
            </p>
            <WorkoutStructureChart
              structure={structure}
              durationMinutes={durationMinutes}
              size="md"
              showCaption={false}
              emphasizeMain
              tone="default"
            />
          </>
        )}
      </div>

      {planHighlight || doneHighlight ? (
        <div
          className={cn(
            "mt-3 grid gap-2",
            planHighlight && doneHighlight ? "grid-cols-2" : "grid-cols-1",
          )}
        >
          {planHighlight ? (
            <div
              className="rounded-[10px] px-3 py-2.5"
              style={{
                background: `color-mix(in srgb, ${ACTUAL_ACCENT} 12%, white)`,
              }}
            >
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--tt-ink-faint)]">
                Plan
              </p>
              <p
                className="mt-0.5 text-[16px] font-extrabold leading-tight tracking-tight tabular-nums"
                style={{ color: ACTUAL_ACCENT }}
              >
                {planHighlight.title}
              </p>
              {planHighlight.pace ? (
                <p
                  className="mt-0.5 text-[12px] font-semibold tabular-nums"
                  style={{
                    color: `color-mix(in srgb, ${ACTUAL_ACCENT} 72%, #111)`,
                  }}
                >
                  {planHighlight.pace}
                </p>
              ) : null}
            </div>
          ) : null}
          {doneHighlight ? (
            <div
              className="rounded-[10px] px-3 py-2.5"
              style={{
                background: `color-mix(in srgb, ${ACTUAL_ACCENT} 12%, white)`,
              }}
            >
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--tt-ink-faint)]">
                Done
              </p>
              <p
                className="mt-0.5 text-[16px] font-extrabold leading-tight tracking-tight tabular-nums"
                style={{ color: ACTUAL_ACCENT }}
              >
                {doneHighlight.title}
              </p>
              {doneHighlight.subtitle ? (
                <p
                  className="mt-0.5 text-[12px] font-semibold tabular-nums"
                  style={{
                    color: `color-mix(in srgb, ${ACTUAL_ACCENT} 72%, #111)`,
                  }}
                >
                  {doneHighlight.subtitle}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {detectedIntervals ? (
        <IntervalRepsTable detected={detectedIntervals} />
      ) : null}

      {showDistTime ? (
        <div className="mt-3 flex items-center gap-0 border-y border-[var(--tt-line,#ebebeb)]">
          {actualDistance || planDistance ? (
            <div className="min-w-0 flex-1 pr-3">
              <CompareMetricCell
                icon={<Route className="h-4 w-4" strokeWidth={1.75} />}
                actual={actualDistance}
                planned={planDistance}
              />
            </div>
          ) : null}
          {(actualDistance || planDistance) &&
          (actualTime || planTime) ? (
            <div className="h-5 w-px shrink-0 bg-[var(--tt-line,#ebebeb)]" />
          ) : null}
          {actualTime || planTime ? (
            <div className="min-w-0 flex-1 pl-3">
              <CompareMetricCell
                icon={<Clock className="h-4 w-4" strokeWidth={1.75} />}
                actual={actualTime}
                planned={planTime}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {phaseChips.length > 0 ? (
        <div
          className={cn(
            "grid divide-x divide-[var(--tt-line,#ebebeb)]",
            phaseChips.length === 1
              ? "grid-cols-1"
              : phaseChips.length === 2
                ? "grid-cols-2"
                : "grid-cols-3",
          )}
        >
          {phaseChips.map((chip) => (
            <div key={chip.key} className="min-w-0 px-3 py-2.5 text-center first:pl-0 last:pr-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--tt-ink-faint)]">
                {chip.label}
              </p>
              <p className="mt-0.5 truncate text-[12px] font-semibold tabular-nums text-[var(--tt-ink)]">
                {chip.summary}
              </p>
            </div>
          ))}
        </div>
      ) : null}

      {doneChips.length > 0 ? (
        <div
          className={cn(
            "grid border-t border-[var(--tt-line,#ebebeb)] divide-x divide-[var(--tt-line,#ebebeb)]",
            doneChips.length === 1
              ? "grid-cols-1"
              : doneChips.length === 2
                ? "grid-cols-2"
                : "grid-cols-3",
          )}
        >
          {doneChips.map((chip) => (
            <div key={chip.key} className="min-w-0 px-3 py-2.5 text-center first:pl-0 last:pr-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--tt-ink-faint)]">
                {chip.label}
              </p>
              <p className="mt-0.5 truncate text-[12px] font-semibold tabular-nums text-[var(--tt-ink)]">
                {chip.summary}
              </p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Actual-only card when there is no builder plan to compare. */
function CompletedActualSplit({
  workout,
  highlight,
  distanceLabel,
  timeLabel,
  chips,
  plannedDistance,
  plannedTime,
  detectedIntervals,
}: {
  workout: PlanWorkoutDetail;
  highlight: { title: string; subtitle: string | null } | null;
  distanceLabel: string | null;
  timeLabel: string | null;
  chips: WorkoutResultMetricSlot[];
  plannedDistance?: string | null;
  plannedTime?: string | null;
  detectedIntervals?: DetectedIntervals | null;
}) {
  const hasSpark = workoutHasActualSparkline(workout);
  const phaseChips = chips.slice(0, 3).map((slot) => ({
    key: slot.label,
    label: ACTUAL_CHIP_SHORT[slot.label] ?? slot.label,
    summary: formatActualChipSummary(slot),
  }));

  return (
    <div className="min-w-0">
      {hasSpark ? (
        <div>
          <WorkoutActualSparkline workout={workout} size="lg" />
        </div>
      ) : null}

      {highlight ? (
        <div
          className="mt-3 rounded-[10px] px-3.5 py-2.5"
          style={{
            background: `color-mix(in srgb, ${ACTUAL_ACCENT} 12%, white)`,
          }}
        >
          <p
            className="text-[18px] font-extrabold leading-tight tracking-tight tabular-nums"
            style={{ color: ACTUAL_ACCENT }}
          >
            {highlight.title}
          </p>
          {highlight.subtitle ? (
            <p
              className="mt-0.5 text-[13px] font-semibold tabular-nums"
              style={{
                color: `color-mix(in srgb, ${ACTUAL_ACCENT} 72%, #111)`,
              }}
            >
              {highlight.subtitle}
            </p>
          ) : null}
        </div>
      ) : null}

      {detectedIntervals ? (
        <IntervalRepsTable detected={detectedIntervals} />
      ) : null}

      {distanceLabel ||
      timeLabel ||
      plannedDistance ||
      plannedTime ? (
        <div className="mt-3 flex items-center gap-0 border-y border-[var(--tt-line,#ebebeb)]">
          {distanceLabel || plannedDistance ? (
            <div className="min-w-0 flex-1 pr-3">
              <CompareMetricCell
                icon={<Route className="h-4 w-4" strokeWidth={1.75} />}
                actual={distanceLabel}
                planned={plannedDistance ?? null}
              />
            </div>
          ) : null}
          {(distanceLabel || plannedDistance) &&
          (timeLabel || plannedTime) ? (
            <div className="h-5 w-px shrink-0 bg-[var(--tt-line,#ebebeb)]" />
          ) : null}
          {timeLabel || plannedTime ? (
            <div className="min-w-0 flex-1 pl-3">
              <CompareMetricCell
                icon={<Clock className="h-4 w-4" strokeWidth={1.75} />}
                actual={timeLabel}
                planned={plannedTime ?? null}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {phaseChips.length > 0 ? (
        <div
          className={cn(
            "grid divide-x divide-[var(--tt-line,#ebebeb)]",
            phaseChips.length === 1
              ? "grid-cols-1"
              : phaseChips.length === 2
                ? "grid-cols-2"
                : "grid-cols-3",
          )}
        >
          {phaseChips.map((chip) => (
            <div
              key={chip.key}
              className="min-w-0 px-3 py-2.5 text-center first:pl-0 last:pr-0"
            >
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--tt-ink-faint)]">
                {chip.label}
              </p>
              <p className="mt-0.5 truncate text-[12px] font-semibold tabular-nums text-[var(--tt-ink)]">
                {chip.summary}
              </p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

type AthleteWorkoutDetailCardProps = {
  workout: PlanWorkoutDetail;
  className?: string;
  /** When false (athlete modal), today/past workouts show Done/Skip in the hero. */
  isCoach?: boolean;
  /** Athlete can link / detach Strava from the hero ⋮ menu. */
  showStravaActions?: boolean;
  onStravaChange?: () => void;
  /** Reschedule + Share live under the hero ⋮ menu (athlete modal). */
  showUtilityActions?: boolean;
  /** Show Edit control when the viewer may change this planned session. */
  canEdit?: boolean;
  /** Show Delete in the ⋮ menu (self-logged for athletes; coach for plan sessions). */
  canDelete?: boolean;
  /** Completed / Skipped chip next to Strava or Done/Skip (athlete modal only). */
  showStatusBadge?: boolean;
  /** Matches training Color / Plain chrome. */
  colorMode?: PlanColorMode;
  /** Green done / muted skipped status chrome (independent of colorMode). */
  showCompletionLayer?: boolean;
  /** Modal / preview use dark; list side panel stays light. */
  heroTone?: HeroTone;
  /** Tighter hero padding for embedded side panels (inbox, roster). */
  compactHero?: boolean;
  /** Minimal right inset when flush against a panel edge. */
  compactFlush?: boolean;
  onShare?: () => void;
  onRescheduleDone?: () => void;
  /** Prefer over DialogClose when detail is not inside a Dialog (e.g. list panel). */
  onClose?: () => void;
  /** Modal parent owns the editor — Edit just requests it (avoids nested dialogs). */
  onRequestEdit?: () => void;
  /** Refresh preview after Edit → Save (side-panel self-contained editor). */
  onEditSaved?: () => void;
};

export function AthleteWorkoutDetailCard({
  workout,
  className,
  isCoach = true,
  showStravaActions = false,
  onStravaChange,
  showUtilityActions = false,
  canEdit = false,
  canDelete = false,
  showStatusBadge = false,
  colorMode: _colorMode = "sport",
  showCompletionLayer = true,
  heroTone = "dark",
  compactHero = false,
  compactFlush = false,
  onShare,
  onRescheduleDone,
  onClose,
  onRequestEdit,
  onEditSaved,
}: AthleteWorkoutDetailCardProps) {
  const loadThresholds = useSessionLoadThresholds();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [detachOpen, setDetachOpen] = useState(false);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePending, startDeleteTransition] = useTransition();
  /** Open nested dialogs after the ⋮ menu finishes closing (avoids swallowed clicks). */
  function openAfterMenuClose(open: () => void) {
    window.setTimeout(open, 0);
  }

  const unitSystem = useUnitSystem();
  const swimUnit = useSwimDistanceUnit();
  const config = getSportEditorConfig(workout.type);
  const metrics = getWorkoutPlanMetrics(
    workout,
    workout.status,
    unitSystem,
    swimUnit,
  );
  const subtitle = getWorkoutCardSubtitle(workout);
  const hasSwimStructure = hasSwimStructureContent(workout.swimStructure);
  const approx = approxMetricsFromTags(workout.tags);
  const stravaSynced = isStravaSynced(workout);
  const stravaUrl = workout.result?.stravaActivityUrl ?? null;
  const showQuickLog = athleteHasQuickLogActions(workout, isCoach);
  const sportColor = SPORT_ACCENT[workout.type];
  const sportLabel = WORKOUT_TYPE_LABELS[workout.type];
  const completed = workout.status === WorkoutStatus.COMPLETED;
  const skipped = workout.status === WorkoutStatus.SKIPPED;
  const statusChrome = showCompletionLayer;
  const darkHero = heroTone === "dark";
  const insetX = compactHero ? (compactFlush ? "pl-2.5 pr-1" : "px-2.5") : "px-5";
  const insetMX = compactHero ? (compactFlush ? "ml-2.5 mr-1" : "mx-2.5") : "mx-5";
  const accentColor = completed
    ? "var(--tt-good)"
    : statusChrome && skipped
      ? "#b91c1c"
      : sportColor;
  const accentSoft = completed
    ? "var(--tt-good)"
    : statusChrome && skipped
      ? "#f5a3a3"
      : sportColor;
  const dividerClass = metricDividerClass(heroTone);
  const metricsRowClass = metricRowClass({ tone: heroTone, compactHero });
  const iconButtonClass = darkHero
    ? "rounded-md p-1.5 text-white/55 transition hover:bg-white/10 hover:text-white"
    : "rounded-md p-1.5 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground";

  const canReschedule =
    showUtilityActions &&
    !workout.isRace &&
    !workout.isRescheduleGhost &&
    workout.type !== WorkoutType.REST &&
    workout.type !== WorkoutType.RECOVERY;

  // Strava link/detach must be in the menu on first paint — don't wait on
  // isStravaConnected() (that made the item pop in after open).
  const showMenu =
    Boolean(stravaUrl) ||
    showStravaActions ||
    canReschedule ||
    Boolean(showUtilityActions && onShare) ||
    canDelete;

  const primary =
    primaryMetricFromTags(workout.tags) ??
    (workout.type === WorkoutType.BIKE
      ? bikePrimaryMetricFromTags(workout.tags)
      : null) ??
    (config.showDistance ? "distance" : "duration");
  const secondaryVisible = secondaryMetricVisibleFromTags(workout.tags);

  const distanceOnCard =
    config.showDistance && (primary === "distance" || secondaryVisible);
  const durationOnCard =
    primary === "duration" || !config.showDistance || secondaryVisible;

  const durationUnit =
    durationUnitFromTags(workout.tags) ?? config.durationUnitDefault;

  const distanceParts = metrics.distance
    ? splitDistanceDisplay(metrics.distance)
    : null;
  const plannedDistanceParts = metrics.plannedDistance
    ? splitDistanceDisplay(metrics.plannedDistance)
    : null;

  const durationMinutes =
    workout.status === WorkoutStatus.COMPLETED &&
    workout.result?.actualDuration != null &&
    workout.result.actualDuration > 0
      ? Math.round(workout.result.actualDuration)
      : workout.plannedDuration != null && workout.plannedDuration > 0
        ? Math.round(workout.plannedDuration)
        : null;
  const durationParts =
    durationMinutes != null
      ? formatWorkoutCardDurationParts(durationMinutes, durationUnit)
      : null;
  const plannedDurationParts =
    workout.plannedDuration != null && workout.plannedDuration > 0
      ? formatWorkoutCardDurationParts(
          Math.round(workout.plannedDuration),
          durationUnit,
        )
      : null;

  const bikeKind =
    workout.type === WorkoutType.BIKE
      ? bikeKindFromTags(workout.tags ?? [])
      : null;
  const intensityLabel =
    workout.type === WorkoutType.SWIM
      ? null
      : bikeKind
        ? bikeKindLabel(bikeKind)
        : workout.sessionType
          ? getSessionTypeLabel(workout.sessionType, workout.type)
          : null;

  const structureRaw = workout.structureRaw ?? workout.structure;
  const structureV2 =
    !hasSwimStructure && isWorkoutStructureV2(structureRaw)
      ? parseStructureV2(structureRaw)
      : null;
  const hasV2Structure = Boolean(
    structureV2 && hasStructureV2Content(structureV2),
  );

  const structureDisplay =
    !hasSwimStructure &&
    !hasV2Structure &&
    workout.structure &&
    hasStructureContent(workout.structure)
      ? buildAthleteStructureDisplay({
          structure: workout.structure,
          plannedDistance: workout.plannedDistance,
          plannedDuration: workout.plannedDuration,
          sportType: workout.type,
        })
      : null;

  const hasBuilderStructure = Boolean(
    structureDisplay && structureDisplay.blocks.length > 0,
  );
  const hasIncludes = hasIncludeItems(workout.structure);

  const fullDescription = workout.description?.trim() || null;
  const showDescriptionDetails =
    Boolean(fullDescription) &&
    !hasSwimStructure &&
    !hasBuilderStructure &&
    !hasV2Structure;

  const showMetricsRow =
    Boolean(intensityLabel) || distanceOnCard || durationOnCard;

  const statusBadge =
    showStatusBadge && skipped ? (
      <StatusPill tone="skipped">Skipped</StatusPill>
    ) : null;

  const dateLabel = formatWorkoutDate(workout.dateKey);
  const coachNotes = workout.coachNotes?.trim() || null;
  const thirdMetric = completed ? resultThirdMetric(workout) : null;
  const actualDistanceParts = metrics.distance
    ? splitDistanceDisplay(metrics.distance)
    : null;
  const plannedDistanceCaption =
    metrics.showPlannedComparison && metrics.plannedDistance
      ? metrics.plannedDistance
      : null;
  const actualTimeLabel =
    workout.result?.actualDuration != null && workout.result.actualDuration > 0
      ? formatResultClock(workout.result.actualDuration)
      : metrics.duration;
  const plannedTimeCaption =
    metrics.showPlannedComparison &&
    workout.plannedDuration != null &&
    workout.plannedDuration > 0
      ? formatResultClock(workout.plannedDuration)
      : metrics.showPlannedComparison && metrics.plannedDuration
        ? metrics.plannedDuration
        : null;
  const stravaSlots =
    completed && stravaSynced
      ? stravaSyncedMetricSlots(
          workout,
          loadThresholds,
          unitSystem,
          swimUnit,
        )
      : null;
  const withPlanned = (slot: WorkoutResultMetricSlot): WorkoutResultMetricSlot => {
    if (slot.label === "Distance") {
      return { ...slot, planned: plannedDistanceCaption };
    }
    if (slot.label === "Time" || slot.label === "Duration") {
      return { ...slot, planned: plannedTimeCaption };
    }
    return slot;
  };
  const stravaPrimary = stravaSlots?.primary.map(withPlanned) ?? [];
  const stravaExtra = stravaSlots?.extra ?? [];
  const summaryPolyline = workout.result?.summaryPolyline?.trim() || null;
  const showRouteMap = Boolean(summaryPolyline);

  const showStructureChart =
    (hasBuilderStructure || hasIncludes) &&
    Boolean(workout.structure) &&
    workout.type !== WorkoutType.STRENGTH &&
    workout.type !== WorkoutType.HYROX;

  const sessionPlanSection = (
    <>
      {hasSwimStructure && workout.swimStructure ? (
        <section className={cn("space-y-2 py-4", insetX)}>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
            Workout details
          </p>
          <SwimWorkoutBuilder
            sections={workout.swimStructure.sections}
            onChange={() => {}}
            readOnly
          />
        </section>
      ) : hasV2Structure && structureV2 ? (
        <>
          <StructureV2AthletePreview
            structure={structureV2}
            compactHero={compactHero}
            initialThumbnails={workout.exerciseThumbnails}
          />
          {hasIncludes && workout.structure?.includeItems ? (
            <section
              className={cn(
                insetMX,
                "mb-4 mt-2 rounded-[8px] bg-[var(--tt-sidebar)] px-3 py-2.5",
              )}
            >
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
                Include
              </p>
              <div className="mt-1.5">
                <IncludeItemsSummary items={workout.structure.includeItems} />
              </div>
            </section>
          ) : null}
        </>
      ) : hasBuilderStructure &&
        structureDisplay &&
        workout.structure &&
        !completed ? (
        <div className={cn(compactHero ? "pt-2" : "pt-3", insetX)}>
          <PlannedBuilderSplit
            structure={workout.structure}
            structureDisplay={structureDisplay}
            durationMinutes={workout.plannedDuration ?? undefined}
            sportColor={sportColor}
            plannedDistance={
              plannedDistanceParts
                ? `${plannedDistanceParts.value}${
                    plannedDistanceParts.unit
                      ? ` ${plannedDistanceParts.unit}`
                      : ""
                  }`
                : metrics.plannedDistance
            }
            plannedTime={
              plannedDurationParts
                ? plannedDurationParts.unit
                  ? `${plannedDurationParts.value} ${plannedDurationParts.unit}`
                  : plannedDurationParts.value
                : workout.plannedDuration != null && workout.plannedDuration > 0
                  ? formatResultClock(workout.plannedDuration)
                  : null
            }
          />
          {hasIncludes && workout.structure.includeItems ? (
            <section
              className={cn(
                "mb-2 mt-3 rounded-[8px] bg-[var(--tt-sidebar)] px-3 py-2.5",
                insetMX,
              )}
            >
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
                Include
              </p>
              <div className="mt-1.5">
                <IncludeItemsSummary items={workout.structure.includeItems} />
              </div>
            </section>
          ) : null}
        </div>
      ) : showStructureChart && workout.structure && !completed ? (
        <div className={cn(compactHero ? "pt-3" : "pt-4", !completed && insetX)}>
          <WorkoutStructureChart
            structure={workout.structure}
            durationMinutes={workout.plannedDuration ?? undefined}
            size="md"
            showCaption
            emphasizeMain
            tone="default"
          />
        </div>
      ) : hasIncludes && workout.structure?.includeItems ? (
        <section
          className={cn(
            insetMX,
            "mb-4 space-y-2 rounded-[8px] bg-[var(--tt-sidebar)] px-3 py-2.5",
          )}
        >
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
            Include
          </p>
          <IncludeItemsSummary items={workout.structure.includeItems} />
          {showDescriptionDetails && fullDescription ? (
            <p className="whitespace-pre-wrap pt-1 text-[14px] leading-relaxed text-[var(--tt-ink)]">
              {fullDescription}
            </p>
          ) : null}
        </section>
      ) : showDescriptionDetails && fullDescription ? (
        <section className={cn("space-y-1.5 pb-4 pt-4 sm:pt-5", insetX)}>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
            Session plan
          </p>
          <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-[var(--tt-ink)]">
            {fullDescription}
          </p>
        </section>
      ) : null}
    </>
  );

  const hasSessionPlanContent =
    showStructureChart ||
    hasSwimStructure ||
    hasV2Structure ||
    hasBuilderStructure ||
    hasIncludes ||
    (showDescriptionDetails && Boolean(fullDescription));

  const completedFallbackSlots: WorkoutResultMetricSlot[] = [
    {
      label: "Distance",
      value: actualDistanceParts?.value ?? "—",
      unit:
        actualDistanceParts?.unit ||
        (config.showDistance ? config.distanceUnit : null),
      planned: plannedDistanceCaption,
    },
    {
      label: "Time",
      value: actualTimeLabel ?? "—",
      planned: plannedTimeCaption,
    },
    {
      label: thirdMetric?.label ?? "Avg pace",
      value: thirdMetric?.value ?? "—",
      unit: thirdMetric?.unit ?? null,
    },
  ];

  const actualPrimarySlots =
    stravaPrimary.length > 0 ? stravaPrimary : completedFallbackSlots;
  const actualExtraSlots = stravaPrimary.length > 0 ? stravaExtra : [];
  const isDistOrTime = (label: string) =>
    label === "Distance" || label === "Time" || label === "Duration";
  const actualDistanceSlot = actualPrimarySlots.find(
    (slot) => slot.label === "Distance",
  );
  const actualTimeSlot = actualPrimarySlots.find(
    (slot) => slot.label === "Time" || slot.label === "Duration",
  );
  const actualHighlightSlot =
    actualPrimarySlots.find((slot) => !isDistOrTime(slot.label)) ??
    actualExtraSlots[0] ??
    null;
  const actualChipSlots = [
    ...actualPrimarySlots.filter(
      (slot) =>
        !isDistOrTime(slot.label) &&
        slot.label !== actualHighlightSlot?.label,
    ),
    ...actualExtraSlots.filter(
      (slot) => slot.label !== actualHighlightSlot?.label,
    ),
  ];
  const actualDistanceLabel = actualDistanceSlot
    ? formatActualChipSummary(actualDistanceSlot)
    : null;
  const actualTimeLabelForCard = actualTimeSlot
    ? formatActualChipSummary(actualTimeSlot)
    : null;
  const actualHighlightDisplay = actualHighlightSlot
    ? {
        title: actualHighlightSlot.value,
        subtitle: actualHighlightSlot.unit
          ? `${actualHighlightSlot.unit} · ${actualHighlightSlot.label}`
          : actualHighlightSlot.label,
      }
    : null;

  const plannedDistanceLabel =
    plannedDistanceParts
      ? `${plannedDistanceParts.value}${
          plannedDistanceParts.unit ? ` ${plannedDistanceParts.unit}` : ""
        }`
      : metrics.plannedDistance ?? null;
  const plannedTimeLabel = plannedDurationParts
    ? plannedDurationParts.unit
      ? `${plannedDurationParts.value} ${plannedDurationParts.unit}`
      : plannedDurationParts.value
    : workout.plannedDuration != null && workout.plannedDuration > 0
      ? formatResultClock(workout.plannedDuration)
      : null;

  const showCompletedSession =
    completed &&
    (Boolean(intensityLabel) ||
      Boolean(plannedDistanceLabel) ||
      Boolean(plannedTimeLabel) ||
      hasSessionPlanContent ||
      Boolean(actualDistanceLabel) ||
      Boolean(actualTimeLabelForCard) ||
      Boolean(actualHighlightDisplay) ||
      actualChipSlots.length > 0 ||
      showRouteMap ||
      Boolean(stravaSynced && workout.result?.stravaActivityId));

  const useSessionCompare =
    Boolean(hasBuilderStructure && structureDisplay && workout.structure);

  const detectedIntervals =
    completed && stravaSynced
      ? detectIntervalsForWorkout({
          stravaLapsCache: workout.result?.stravaLapsCache,
          structure: workout.structure ?? null,
          sport: workout.type,
          unitPrefs: { unitSystem, swimDistanceUnit: swimUnit },
        })
      : null;

  return (
    <div className={cn(className)}>
      <div
        className={cn(
          "tt-workout-hero px-5 pb-5 pt-5",
          compactHero && (compactFlush ? "pl-2.5 pr-1 pb-2 pt-2" : "px-2.5 pb-2 pt-2"),
          darkHero
            ? "tt-workout-hero--dark text-white/[0.92]"
            : "bg-white text-[var(--tt-ink)]",
        )}
      >
        <div
          className={cn(
            "relative flex items-start gap-3",
            compactHero
              ? canEdit
                ? "pr-14"
                : "pr-8"
              : canEdit && statusBadge && (showQuickLog || stravaSynced)
                ? "pr-[16.5rem]"
                : canEdit && (showQuickLog || stravaSynced)
                  ? "pr-[11rem]"
                  : canEdit && statusBadge
                    ? "pr-[12.5rem]"
                    : canEdit
                      ? "pr-[6.5rem]"
                      : statusBadge && (showQuickLog || stravaSynced)
                        ? "pr-[13rem]"
                        : showQuickLog || stravaSynced
                          ? "pr-[7.5rem]"
                          : statusBadge
                            ? "pr-[9rem]"
                            : "pr-16",
          )}
        >
          {darkHero ? (
            <div className="mt-0.5 shrink-0">
              <WorkoutSportIcon
                type={workout.type}
                isRace={workout.isRace}
                size="md"
                className={
                  completed
                    ? "!bg-[color-mix(in_srgb,var(--tt-good)_22%,transparent)] !text-[var(--tt-good)]"
                    : statusChrome && skipped
                      ? "!bg-[color-mix(in_srgb,#b91c1c_22%,transparent)] !text-[#fca5a5]"
                      : undefined
                }
              />
            </div>
          ) : (
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px]"
              style={{
                background: `color-mix(in srgb, ${accentSoft} 12%, white)`,
                color: accentColor,
              }}
            >
              <WorkoutSportIcon
                type={workout.type}
                isRace={workout.isRace}
                size="xs"
                appearance="outline"
                className="!h-auto !w-auto !border-0 !bg-transparent"
              />
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <h2
                className={cn(
                  "text-[18px] font-bold leading-snug",
                  darkHero ? "text-white" : "text-[var(--tt-ink)]",
                )}
              >
                {workout.title}
              </h2>
              {workout.selfLogged ? <SelfAddedBadge /> : null}
              <RescheduleBadge workout={workout} />
            </div>
            <p
              className={cn(
                "mt-0.5 text-[12px]",
                darkHero ? "text-white/55" : "text-[var(--tt-ink-soft)]",
              )}
            >
              <span
                className={cn("font-semibold", darkHero && "text-white/75")}
                style={darkHero ? undefined : { color: accentColor }}
              >
                {sportLabel}
              </span>
              {" · "}
              {dateLabel}
              {subtitle &&
              !showDescriptionDetails &&
              !hasBuilderStructure &&
              !hasV2Structure ? (
                <>
                  {" · "}
                  {subtitle}
                </>
              ) : null}
            </p>
            {completed ? (
              <p
                className={cn(
                  "mt-1 inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide",
                  darkHero ? "text-[#86d39a]" : "text-[var(--tt-good)]",
                )}
              >
                <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                Completed
              </p>
            ) : null}
          </div>

          <div className="absolute right-0 top-0 z-10 flex items-center gap-1.5">
            {canEdit ? (
              onRequestEdit ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    onRequestEdit()
                  }}
                  className={
                    compactHero
                      ? "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/70 transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/30"
                      : darkHero
                        ? "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-white/10 px-2.5 text-xs font-semibold text-white transition hover:bg-white/16 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/30"
                        : "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-white px-2.5 text-xs font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/30"
                  }
                  aria-label={`Edit ${workout.title}`}
                  title="Edit"
                >
                  <Pencil
                    className={compactHero ? "h-3 w-3" : "h-3.5 w-3.5"}
                    strokeWidth={2}
                  />
                  {compactHero ? null : <span>Edit</span>}
                </button>
              ) : (
                <EditPlanWorkoutButton
                  workout={workout}
                  selfLoggedCreate={!isCoach}
                  heroTone={heroTone}
                  compact={compactHero}
                  onSaved={onEditSaved}
                />
              )
            ) : null}
            {statusBadge}
            {stravaSynced ? (
              <StravaSyncedIndicator
                workout={workout}
                variant="wordmark"
                size="xs"
              />
            ) : showQuickLog ? (
              <AthleteWorkoutQuickActions
                workout={workout}
                isCoach={isCoach}
                size="sm"
              />
            ) : null}

            {showMenu ? (
              <DropdownMenu.Root
                modal={false}
                open={menuOpen}
                onOpenChange={setMenuOpen}
              >
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label="Workout actions"
                    className={iconButtonClass}
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={6}
                    collisionPadding={8}
                    data-tt-floating-ui=""
                    className="pointer-events-auto z-[250] min-w-[12.5rem] overflow-hidden rounded-[10px] border border-border bg-card p-1 shadow-lg"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onCloseAutoFocus={(e) => e.preventDefault()}
                  >
                    {canReschedule ? (
                      <DropdownMenu.Item
                        onSelect={() =>
                          openAfterMenuClose(() => setRescheduleOpen(true))
                        }
                        className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-foreground/[0.04]"
                      >
                        <CalendarClock className="h-3.5 w-3.5 text-muted-foreground" />
                        Reschedule
                      </DropdownMenu.Item>
                    ) : null}
                    {showUtilityActions && onShare ? (
                      <DropdownMenu.Item
                        onSelect={() => onShare()}
                        className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-foreground/[0.04]"
                      >
                        <Share2 className="h-3.5 w-3.5 text-muted-foreground" />
                        Share card
                      </DropdownMenu.Item>
                    ) : null}
                    {stravaUrl ? (
                      <DropdownMenu.Item
                        onSelect={() => {
                          window.open(
                            stravaUrl,
                            "_blank",
                            "noopener,noreferrer",
                          );
                        }}
                        className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-foreground/[0.04]"
                      >
                        <ExternalLink className="h-3.5 w-3.5 text-[#FC4C02]" />
                        View on Strava
                      </DropdownMenu.Item>
                    ) : null}
                    {showStravaActions && !stravaSynced ? (
                      <DropdownMenu.Item
                        onSelect={() =>
                          openAfterMenuClose(() => setLinkOpen(true))
                        }
                        className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-foreground/[0.04]"
                      >
                        <Link2 className="h-3.5 w-3.5 text-[#FC4C02]" />
                        Link Strava activity
                      </DropdownMenu.Item>
                    ) : null}
                    {showStravaActions && stravaSynced ? (
                      <DropdownMenu.Item
                        onSelect={() =>
                          openAfterMenuClose(() => setDetachOpen(true))
                        }
                        className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-foreground/[0.04]"
                      >
                        <Unlink className="h-3.5 w-3.5 text-muted-foreground" />
                        {workout.selfLogged
                          ? 'Remove from plan'
                          : 'Detach Strava activity'}
                      </DropdownMenu.Item>
                    ) : null}
                    {canDelete ? (
                      <DropdownMenu.Item
                        onSelect={() =>
                          openAfterMenuClose(() => setDeleteOpen(true))
                        }
                        className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-sm text-destructive outline-none data-[highlighted]:bg-destructive/5"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </DropdownMenu.Item>
                    ) : null}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            ) : null}

            {onClose ? (
              <button
                type="button"
                onClick={onClose}
                className={iconButtonClass}
              >
                <X className="h-4 w-4" />
                <span className="sr-only">Close</span>
              </button>
            ) : null}
          </div>
        </div>

        {showStravaActions ? (
          <>
            <StravaLinkPicker
              workoutId={workout.id}
              hideTrigger
              open={linkOpen}
              onOpenChange={setLinkOpen}
              onLinked={onStravaChange}
            />
            <StravaDetachButton
              workoutId={workout.id}
              selfLogged={Boolean(workout.selfLogged)}
              hideTrigger
              open={detachOpen}
              onOpenChange={setDetachOpen}
              onDetached={(result) => {
                if (result?.removed) onClose?.()
                onStravaChange?.()
              }}
            />
          </>
        ) : null}

        {canDelete ? (
          <ConfirmDialog
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            title="Remove workout?"
            description={`“${workout.title}” will be removed from the plan.`}
            confirmLabel="Remove"
            pending={deletePending}
            onConfirm={() => {
              startDeleteTransition(async () => {
                const formData = new FormData()
                formData.set("workoutId", workout.id)
                await deleteWorkout(formData)
                invalidatePlanWorkoutDetailCache(workout.id)
                notifyWorkoutDeleted(workout.id)
                setDeleteOpen(false)
                onClose?.()
                router.refresh()
              })
            }}
          />
        ) : null}

        {canReschedule ? (
          <RescheduleWorkoutModal
            workout={workout}
            open={rescheduleOpen}
            onOpenChange={setRescheduleOpen}
            onDone={onRescheduleDone}
          />
        ) : null}

        {/* Completed actuals render below Planned — keep hero metrics for upcoming only. */}
        {!completed && showMetricsRow ? (
          <div className={metricsRowClass}>
            {intensityLabel ? (
              <>
                <HeroMetricColumn
                  tone={heroTone}
                  label="Workout type"
                  value={intensityLabel}
                  icon={
                    isHardIntensity(intensityLabel) ? (
                      <Flame
                        className={cn(
                          "h-3 w-3",
                          darkHero ? "text-[#fca5a5]" : "text-[#B91C1C]",
                        )}
                        strokeWidth={2.25}
                      />
                    ) : undefined
                  }
                />
                {distanceOnCard || durationOnCard ? (
                  <div className={dividerClass} />
                ) : null}
              </>
            ) : null}

            {distanceOnCard ? (
              <>
                <HeroMetricColumn
                  tone={heroTone}
                  label="Distance"
                  value={distanceParts?.value ?? null}
                  unit={distanceParts?.unit || config.distanceUnit}
                  approximate={approx.distance}
                  planned={
                    metrics.showPlannedComparison && plannedDistanceParts
                      ? `${plannedDistanceParts.value}${
                          plannedDistanceParts.unit
                            ? ` ${plannedDistanceParts.unit}`
                            : ""
                        }`
                      : null
                  }
                  icon={<Link2 className="h-3 w-3" strokeWidth={1.75} />}
                />
                {durationOnCard ? <div className={dividerClass} /> : null}
              </>
            ) : null}

            {durationOnCard ? (
              <HeroMetricColumn
                tone={heroTone}
                label="Time"
                value={durationParts?.value ?? null}
                unit={durationParts?.unit ?? null}
                approximate={approx.duration}
                planned={
                  metrics.showPlannedComparison && plannedDurationParts
                    ? `${plannedDurationParts.value} ${plannedDurationParts.unit}`
                    : null
                }
                icon={<Clock className="h-3 w-3" strokeWidth={1.75} />}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {showCompletedSession ? (
        <section
          className={cn(
            "border-b border-[var(--tt-line)]",
            compactHero ? "space-y-3 py-3" : "space-y-3 py-4",
            insetX,
          )}
        >
          {intensityLabel && useSessionCompare ? (
            <p className="text-[12px] font-semibold text-[var(--tt-ink-soft)]">
              {sportLabel}
              {" · "}
              {intensityLabel}
            </p>
          ) : null}

          {useSessionCompare && structureDisplay && workout.structure ? (
            <SessionCompareCard
              structure={workout.structure}
              structureDisplay={structureDisplay}
              durationMinutes={workout.plannedDuration ?? undefined}
              plannedDistance={plannedDistanceLabel}
              plannedTime={plannedTimeLabel}
              workout={workout}
              actualHighlight={actualHighlightDisplay}
              actualDistance={actualDistanceLabel}
              actualTime={actualTimeLabelForCard}
              actualChips={actualChipSlots}
              detectedIntervals={detectedIntervals}
            />
          ) : (
            <>
              {hasSessionPlanContent ? sessionPlanSection : null}
              <CompletedActualSplit
                workout={workout}
                highlight={
                  detectedIntervals
                    ? intervalDoneHighlight(detectedIntervals)
                    : actualHighlightDisplay
                }
                distanceLabel={actualDistanceLabel}
                timeLabel={actualTimeLabelForCard}
                chips={actualChipSlots}
                plannedDistance={plannedDistanceLabel}
                plannedTime={plannedTimeLabel}
                detectedIntervals={detectedIntervals}
              />
            </>
          )}

          {useSessionCompare &&
          hasIncludes &&
          workout.structure?.includeItems ? (
            <section className="rounded-[8px] bg-[var(--tt-sidebar)] px-3 py-2.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
                Include
              </p>
              <div className="mt-1.5">
                <IncludeItemsSummary items={workout.structure.includeItems} />
              </div>
            </section>
          ) : null}

          {showRouteMap && summaryPolyline ? (
            <ActivityRouteMap
              summaryPolyline={summaryPolyline}
              routeColor={sportColor}
              className="w-full"
            />
          ) : null}
          {stravaSynced && workout.result?.stravaActivityId ? (
            <ActivityLapsWidget
              workoutId={workout.id}
              sport={workout.type}
              initialCache={workout.result?.stravaLapsCache}
              className="mx-0 mt-0"
            />
          ) : null}
        </section>
      ) : null}

      {!completed && showRouteMap && summaryPolyline ? (
        <div
          className={cn("space-y-3 pb-2", compactHero ? "pt-3" : "pt-4", insetX)}
        >
          <ActivityRouteMap
            summaryPolyline={summaryPolyline}
            routeColor={sportColor}
            className="w-full"
          />
        </div>
      ) : null}

      {!completed ? sessionPlanSection : null}

      {workout.planSource ? (
        <section className={cn("space-y-1 py-4", insetX)}>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
            Source
          </p>
          <p className="text-[14px] font-medium text-[var(--tt-ink)]">
            {workout.planSource.title}
          </p>
          <p className="text-[13px] text-[var(--tt-ink-soft,#6b6b6b)]">
            Week {workout.planSource.weekIndex + 1} ·{" "}
            {["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][
              workout.planSource.dayOfWeek
            ] ?? "Day"}
          </p>
        </section>
      ) : null}

      {coachNotes ? (
        <section className={cn("space-y-1.5 py-4", insetX)}>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--tt-ink-faint)]">
            <MessageSquare className="h-3 w-3" strokeWidth={2.25} />
            Coach notes
            {workout.coachNotesPrivate ? (
              <span className="ml-0.5 font-medium normal-case tracking-normal">
                · private
              </span>
            ) : null}
          </div>
          <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-[var(--tt-ink)]">
            {coachNotes}
          </p>
        </section>
      ) : null}
    </div>
  );
}
