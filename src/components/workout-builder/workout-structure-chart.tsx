"use client";

import { useMemo, useState, type DragEvent } from "react";
import type { WorkoutStructure } from "@/lib/workout-builder/types";
import { buildStructureChart, type StructureChartModel } from "@/lib/workout-builder/structure-chart";
import { intensityChartClass } from "@/lib/workout-builder/intensity-colors";
import {
  DragInsertIndicatorVertical,
  insertIndexFromDragEventX,
  isMeaningfulInsert,
  targetIndexFromInsert,
} from "@/components/ui/drag-insert-indicator";
import { cn } from "@/lib/utils";

const TONE_SEGMENT_CLASS = {
  muted: "bg-neutral-400/40 dark:bg-neutral-400/35",
  completed: "bg-emerald-500/40",
  skipped: "bg-red-400/50",
  /** Monochrome in the parent’s `--tt-sport-color` (day/session card). */
  sport: "bg-[var(--tt-sport-color,#9ca3af)]/40",
} as const;

export type StructureChartTone =
  | "default"
  | "muted"
  | "completed"
  | "skipped"
  | "sport";

type ChartSize = "xs" | "card" | "cardLg" | "sm" | "md";

type WorkoutStructureChartProps = {
  structure?: WorkoutStructure | null;
  /** Precomputed silhouette (Training cards) — skips parsing full structure. */
  chartModel?: StructureChartModel | null;
  size?: ChartSize;
  showCaption?: boolean;
  /** Scales the easy-run silhouette when the chart is include-only. */
  durationMinutes?: number;
  /** Monochrome modes for plan data cards; default keeps multi-color builder chart. */
  tone?: StructureChartTone;
  /**
   * Dim warm-up / cool-down regions so the main set (e.g. 8×1000) reads as the focus.
   * Uses block `section` when present; otherwise dims warmup/cooldown segment kinds.
   */
  emphasizeMain?: boolean;
  className?: string;
  /**
   * When set (and the chart has block groups), regions are draggable to reorder
   * blocks. `from`/`to` are flattenStructure indices.
   */
  onReorderBlocks?: (fromIndex: number, toIndex: number) => void;
};

/** `sm`/`md` preserve builder & detail chart heights; `xs`/`card*` are plan data-card sizes. */
const HEIGHT: Record<ChartSize, string> = {
  xs: "h-2.5",
  card: "h-3",
  cardLg: "h-4",
  sm: "h-7",
  md: "h-9",
};

export function WorkoutStructureChart({
  structure,
  chartModel: chartModelProp,
  size = "sm",
  showCaption = true,
  durationMinutes,
  tone = "default",
  emphasizeMain = false,
  className,
  onReorderBlocks,
}: WorkoutStructureChartProps) {
  const model = useMemo(() => {
    if (chartModelProp) return chartModelProp;
    return buildStructureChart(structure, { durationMinutes });
  }, [chartModelProp, structure, durationMinutes]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [insertIndex, setInsertIndex] = useState<number | null>(null);

  if (!model) return null;

  const chartModel = model;
  const chartHeight = HEIGHT[size];
  const monochrome =
    tone === "muted" ||
    tone === "completed" ||
    tone === "skipped" ||
    tone === "sport";
  const sortable =
    Boolean(onReorderBlocks) &&
    !monochrome &&
    chartModel.blocks != null &&
    chartModel.blocks.length > 1;
  const hasSectionMeta = Boolean(
    chartModel.blocks?.some((block) => block.section != null),
  );

  function clearDrag() {
    setDragIndex(null);
    setInsertIndex(null);
  }

  function handleDropAt(insertAt: number) {
    if (dragIndex === null || !onReorderBlocks) {
      clearDrag();
      return;
    }
    if (!isMeaningfulInsert(dragIndex, insertAt)) {
      clearDrag();
      return;
    }
    onReorderBlocks(dragIndex, targetIndexFromInsert(dragIndex, insertAt));
    clearDrag();
  }

  const showInsertAt = (slot: number) =>
    sortable &&
    dragIndex != null &&
    insertIndex === slot &&
    isMeaningfulInsert(dragIndex, slot);

  function segmentDimmed(kind: (typeof chartModel.segments)[number]["kind"]) {
    if (!emphasizeMain || hasSectionMeta) return false;
    return kind === "warmup" || kind === "cooldown" || kind === "easy" || kind === "rest";
  }

  function renderSegments(
    segments: (typeof chartModel)["segments"],
    keyPrefix: string,
  ) {
    return segments.map((segment, index) => (
      <div
        key={`${keyPrefix}-${segment.kind}-${index}`}
        className={cn(
          "min-w-px shrink-0 rounded-t-[2px] transition-opacity",
          monochrome
            ? TONE_SEGMENT_CLASS[tone]
            : intensityChartClass(segment.intensity),
          segmentDimmed(segment.kind) && "opacity-35",
        )}
        style={{
          flexGrow: segment.weight,
          flexBasis: 0,
          height: `${Math.max(8, Math.round(segment.intensity * 100))}%`,
        }}
      />
    ));
  }

  return (
    <div className={cn("min-w-0", className)}>
      <div
        className={cn(
          "relative w-full",
          chartHeight,
          !monochrome && "border-b border-border/50",
        )}
        role={sortable ? "list" : "img"}
        aria-label={
          sortable
            ? "Workout intensity profile — drag regions to reorder blocks"
            : chartModel.caption || "Workout intensity profile"
        }
      >
        {sortable && chartModel.blocks ? (
          <div className="absolute inset-0 flex min-w-0 items-stretch overflow-hidden">
            {chartModel.blocks.map((block) => (
              <div
                key={block.id}
                className="relative flex h-full min-w-0"
                style={{ flexGrow: block.weight, flexBasis: 0 }}
                onDragOver={(e: DragEvent<HTMLDivElement>) => {
                  if (!sortable) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  const next = insertIndexFromDragEventX(e, block.index);
                  if (next !== insertIndex) setInsertIndex(next);
                }}
                onDrop={(e: DragEvent<HTMLDivElement>) => {
                  e.preventDefault();
                  handleDropAt(insertIndexFromDragEventX(e, block.index));
                }}
              >
                <DragInsertIndicatorVertical show={Boolean(showInsertAt(block.index))} />
                <div
                  role="listitem"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(block.index));
                    setDragIndex(block.index);
                  }}
                  onDragEnd={clearDrag}
                  title="Drag to reorder"
                  className={cn(
                    "flex h-full min-w-0 flex-1 cursor-grab items-end gap-px active:cursor-grabbing",
                    dragIndex === block.index && "opacity-45",
                    emphasizeMain &&
                      block.section &&
                      block.section !== "mainSet" &&
                      "opacity-35",
                  )}
                >
                  {renderSegments(block.segments, block.id)}
                </div>
              </div>
            ))}
            <div className="relative w-0 shrink-0 self-stretch">
              <DragInsertIndicatorVertical
                show={Boolean(showInsertAt(chartModel.blocks.length))}
              />
            </div>
          </div>
        ) : chartModel.blocks && emphasizeMain ? (
          <div className="absolute inset-0 flex min-w-0 items-end overflow-hidden">
            {chartModel.blocks.map((block) => (
              <div
                key={block.id}
                className={cn(
                  "flex h-full min-w-0 items-end gap-px",
                  block.section &&
                    block.section !== "mainSet" &&
                    "opacity-35",
                )}
                style={{ flexGrow: block.weight, flexBasis: 0 }}
              >
                {renderSegments(block.segments, block.id)}
              </div>
            ))}
          </div>
        ) : (
          <div className="absolute inset-0 flex min-w-0 items-end gap-px overflow-hidden">
            {renderSegments(chartModel.segments, "seg")}
          </div>
        )}
      </div>
      {showCaption && chartModel.caption && (
        <p
          className={cn(
            "mt-1.5 font-semibold tabular-nums tracking-tight text-[var(--tt-ink,#111)]",
            emphasizeMain
              ? size === "md"
                ? "text-sm leading-snug"
                : "text-[13px] leading-snug"
              : cn(
                  "font-normal text-muted-foreground",
                  size === "md" ? "text-xs leading-snug" : "text-[10px] leading-snug",
                ),
          )}
        >
          {chartModel.caption}
          {sortable ? " · drag graph to reorder" : null}
        </p>
      )}
    </div>
  );
}
