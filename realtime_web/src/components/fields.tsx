import * as React from "react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/**
 * The raw config key, rendered as the pale violet capsule used throughout the
 * diagrams (`#F5F3FF` fill, `#6D28D9` text). `normal-case` and
 * `tracking-normal` are load bearing: the capsule may sit inside a heading that
 * would otherwise letter-space keys such as `rms_mix_rate`.
 */
export function ParamTag({ name }: { name: string }) {
  return (
    <code className="inline-flex shrink-0 items-center rounded-full bg-violet-50 px-2 py-[1px] font-mono text-[10px] font-medium normal-case leading-[15px] tracking-normal text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">
      {name}
    </code>
  );
}

export interface SliderFieldProps {
  label: string;
  tag?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  hint?: string;
  /** Rendered under the left end of the track, e.g. `-16`. */
  minLabel?: string;
  /** Rendered under the right end of the track, e.g. `+16`. */
  maxLabel?: string;
  disabled?: boolean;
  format?: (value: number) => string;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
}

export function SliderField({
  label,
  tag,
  value,
  min,
  max,
  step,
  hint,
  minLabel,
  maxLabel,
  disabled,
  format,
  onChange,
  onCommit,
}: SliderFieldProps) {
  const display = format ? format(value) : step < 1 ? value.toFixed(2) : value.toFixed(0);
  return (
    <div className={cn("space-y-2", disabled && "opacity-55")}>
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Label className="text-[12.5px] font-medium text-slate-600 dark:text-slate-300">
            {label}
          </Label>
          {tag ? <ParamTag name={tag} /> : null}
        </div>
        <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-foreground">
          {display}
        </span>
      </div>
      <Slider
        value={[value]}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={(next) => onChange(next[0])}
        onValueCommit={(next) => onCommit?.(next[0])}
      />
      {minLabel || maxLabel ? (
        <div className="flex items-center justify-between font-mono text-[10px] text-slate-400 dark:text-slate-500">
          <span>{minLabel}</span>
          <span>{maxLabel}</span>
        </div>
      ) : null}
      {hint ? (
        <p className="text-[11px] leading-relaxed text-muted-foreground/85">{hint}</p>
      ) : null}
    </div>
  );
}

interface LocalSliderFieldProps extends Omit<SliderFieldProps, "value" | "onChange" | "onCommit"> {
  value: number;
  onCommit: (value: number) => void;
}

/**
 * Structural parameters (block length, crossfade, extra context) reallocate the
 * audio buffers, so they are applied once on release instead of per pixel of
 * drag. The local copy also survives the 1.5 s status poll.
 */
export function LocalSliderField({ value, onCommit, ...rest }: LocalSliderFieldProps) {
  const [draft, setDraft] = React.useState(value);
  React.useEffect(() => setDraft(value), [value]);
  return (
    <SliderField {...rest} value={draft} onChange={setDraft} onCommit={onCommit} />
  );
}

export interface SwitchFieldProps {
  label: string;
  tag?: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

export function SwitchField({ label, tag, hint, checked, disabled, onChange }: SwitchFieldProps) {
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-4 rounded-xl border border-border/80 bg-slate-50/60 px-3.5 py-2.5 dark:bg-slate-900/40",
        disabled && "opacity-55",
      )}
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Label className="text-[12.5px] font-medium text-foreground">{label}</Label>
          {tag ? <ParamTag name={tag} /> : null}
        </div>
        {hint ? (
          <p className="text-[11px] leading-relaxed text-muted-foreground/85">{hint}</p>
        ) : null}
      </div>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectFieldProps {
  label: string;
  tag?: string;
  value: string;
  options: SelectOption[];
  placeholder?: string;
  note?: React.ReactNode;
  disabled?: boolean;
  onValueChange: (value: string) => void;
}

export function SelectField({
  label,
  tag,
  value,
  options,
  placeholder = "未选择",
  note,
  disabled,
  onValueChange,
}: SelectFieldProps) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Label className="text-[12.5px] font-medium text-slate-600 dark:text-slate-300">
          {label}
        </Label>
        {tag ? <ParamTag name={tag} /> : null}
      </div>
      <Select value={value} disabled={disabled} onValueChange={onValueChange}>
        <SelectTrigger>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {note ? (
        <div className="text-[11px] leading-relaxed text-muted-foreground/85">{note}</div>
      ) : null}
    </div>
  );
}

/**
 * One cell of the five-column telemetry strip. Kept here rather than in the
 * control bar so that the VBAN monitor reuses exactly the same type scale.
 */
export function MetricStat({
  label,
  value,
  unit,
  tone = "default",
  hint,
  adornment,
}: {
  label: string;
  value: string | number;
  unit?: string;
  tone?: "default" | "warn" | "ok" | "sleep";
  hint?: string;
  adornment?: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
        <span className="truncate">{label}</span>
        {adornment}
      </div>
      <div className="mt-1 flex items-baseline gap-1">
        <span
          className={cn(
            "font-mono text-[19px] font-semibold leading-none tabular-nums tracking-tight",
            tone === "warn" && "text-amber-600 dark:text-amber-400",
            tone === "ok" && "text-emerald-600 dark:text-emerald-400",
            tone === "sleep" && "text-sky-600 dark:text-sky-400",
            tone === "default" && "text-foreground",
          )}
        >
          {value}
        </span>
        {unit ? <span className="text-[11px] text-slate-500">{unit}</span> : null}
      </div>
      {hint ? (
        <div className="mt-1 truncate text-[10.5px] text-slate-500 dark:text-slate-400" title={hint}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}
