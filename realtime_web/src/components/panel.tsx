import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ParamTag } from "@/components/fields";

/**
 * Shared shell for the panels: title + inline capsules, and the description
 * underneath. Exported so the six section panels keep one header rhythm even
 * though their bodies differ.
 */
export function PanelHeader({
  title,
  tags,
  badge,
  children,
  aside,
}: {
  title: string;
  tags?: string[];
  badge?: React.ReactNode;
  children?: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
      <div className="min-w-0 space-y-1">
        <CardTitle>
          {title}
          {tags?.map((tag) => <ParamTag key={tag} name={tag} />)}
          {badge}
        </CardTitle>
        {children ? <CardDescription>{children}</CardDescription> : null}
      </div>
      {aside ? <div className="shrink-0">{aside}</div> : null}
    </CardHeader>
  );
}

/** Green "hot parameter" capsule. */
export function HotBadge({ text = "免重启 · 即时生效" }: { text?: string }) {
  return (
    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-[2px] text-[10px] font-medium leading-tight text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
      {text}
    </span>
  );
}

/** Amber "structural parameter" capsule. */
export function StructuralBadge({ text = "变更后重建并重启" }: { text?: string }) {
  return (
    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-[2px] text-[10px] font-medium leading-tight text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300">
      {text}
    </span>
  );
}

/** Sky capsule for the silence-sleep gate. */
export function SleepBadge({ text = "静音休眠 · 省电" }: { text?: string }) {
  return (
    <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-[2px] text-[10px] font-medium leading-tight text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/15 dark:text-sky-300">
      {text}
    </span>
  );
}

/** Re-exported so panels only need one import for the card shell. */
export { Card, CardContent, CardDescription, CardHeader, CardTitle };
