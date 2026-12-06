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
 * The raw config key, shown next to the Chinese label so the panel maps onto
 * the JSON payload one to one. `normal-case` and `tracking-normal` are load
 * bearing: inside `CardTitle` the surrounding `uppercase tracking-wider` would
 * otherwise mangle keys such as `rms_mix_rate`.
 */
export function ParamTag({ name }: { name: string }) {
  return (
    <code className="rounded border border-border/60 bg-secondary/80 px-1.5 py-0.5 font-mono text-[10px] font-normal normal-case leading-none tracking-normal text-muted-foreground">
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
  disabled,
  format,
  onChange,
  onCommit,
}: SliderFieldProps) {
  const display = format ? format(value) : step < 1 ? value.toFixed(2) : value.toFixed(0);
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
          {tag ? <ParamTag name={tag} /> : null}
        </div>
        <span className="shrink-0 font-mono text-sm tabular-nums text-foreground">{display}</span>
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
      {hint ? (
        <p className="text-[11px] leading-relaxed text-muted-foreground/70">{hint}</p>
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
    <div className="flex items-start justify-between gap-4 rounded-lg border border-border/60 bg-secondary/40 px-3 py-2.5">
      <div className="space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Label className="text-xs font-medium text-foreground">{label}</Label>
          {tag ? <ParamTag name={tag} /> : null}
        </div>
        {hint ? <p className="text-[11px] leading-relaxed text-muted-foreground">{hint}</p> : null}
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
  value: string;
  options: SelectOption[];
  placeholder?: string;
  note?: React.ReactNode;
  disabled?: boolean;
  onValueChange: (value: string) => void;
}

export function SelectField({
  label,
  value,
  options,
  placeholder = "未选择",
  note,
  disabled,
  onValueChange,
}: SelectFieldProps) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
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
      {note ? <div className="text-[11px] leading-relaxed text-muted-foreground/70">{note}</div> : null}
    </div>
  );
}

export function MetricStat({
  label,
  value,
  unit,
  tone = "default",
  hint,
}: {
  label: string;
  value: string | number;
  unit?: string;
  tone?: "default" | "warn" | "ok";
  hint?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground/80">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1">
        <span
          className={cn(
            "font-mono text-lg leading-tight tabular-nums",
            tone === "warn" && "text-amber-600 dark:text-amber-400",
            tone === "ok" && "text-emerald-600 dark:text-emerald-400",
            tone === "default" && "text-foreground",
          )}
        >
          {value}
        </span>
        {unit ? <span className="text-xs text-muted-foreground">{unit}</span> : null}
      </div>
      {hint ? <div className="truncate text-[11px] text-muted-foreground/70">{hint}</div> : null}
    </div>
  );
}
