import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * The pill track used for mutually exclusive choices in the diagrams: a
 * `#F1F5F9` trough with an inset selected segment. Selection is expressed either
 * as a white chip with a hairline (light contexts) or as a solid violet chip
 * (primary contexts, e.g. the output-mode switch).
 */
export interface SegmentedProps<T extends string | number> {
  value: T;
  options: { value: T; label: React.ReactNode; title?: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** `chip` = white raised chip; `solid` = violet fill; `tint` = violet tint. */
  tone?: "chip" | "solid" | "tint";
  className?: string;
  size?: "xs" | "sm";
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  disabled,
  tone = "chip",
  className,
  size = "sm",
}: SegmentedProps<T>) {
  return (
    <div
      role="tablist"
      className={cn(
        "inline-flex items-center rounded-full bg-slate-100 p-[3px] dark:bg-slate-800/80",
        disabled && "opacity-50",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="tab"
            aria-selected={active}
            title={option.title}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex items-center justify-center gap-1 rounded-full whitespace-nowrap font-medium transition-colors",
              size === "xs" ? "px-2 py-[3px] text-[10.5px]" : "px-3 py-[5px] text-[11.5px]",
              tone === "solid"
                ? active
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                : tone === "tint"
                  ? active
                    ? "bg-violet-100 font-semibold text-violet-700 dark:bg-violet-500/20 dark:text-violet-300"
                    : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                  : active
                    ? "border border-border bg-card text-foreground shadow-sm"
                    : "border border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
