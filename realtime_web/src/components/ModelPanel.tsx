import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/fields";
import {
  Card,
  CardContent,
  PanelHeader,
  StructuralBadge,
} from "@/components/panel";
import type { ApiState } from "@/hooks/useRealtimeApi";
import { cn } from "@/lib/utils";
import { ArrowRight, RefreshCw, Search } from "lucide-react";

function stem(path: string | undefined): string {
  if (!path) return "未选择";
  const file = path.split("/").pop() ?? path;
  return file.replace(/\.[^.]+$/, "");
}

const NO_INDEX = "__none__";

export function ModelPanel({ api }: { api: ApiState }) {
  const config = api.status?.config;
  const weights = api.models?.weights ?? [];
  const indices = api.models?.indices ?? [];

  const weightOptions = useMemo(
    () => weights.map((path) => ({ value: path, label: stem(path) })),
    [weights],
  );
  const indexOptions = useMemo(
    () => [
      { value: NO_INDEX, label: "不使用索引（index_rate 归零）" },
      ...indices.map((path) => ({ value: path, label: stem(path) })),
    ],
    [indices],
  );

  const matched = indices.some((path) => stem(path) === stem(config?.pth_path ?? ""));

  const handleWeight = (next: string) => {
    const match = indices.find((path) => stem(path) === stem(next));
    if (match) {
      void api.apply({ pth_path: next, index_path: match });
      return;
    }
    void api.apply({ pth_path: next, index_path: "", index_rate: 0 });
  };

  const handleIndex = (next: string) => {
    if (next === NO_INDEX) {
      void api.apply({ index_path: "", index_rate: 0 });
      return;
    }
    void api.apply({ index_path: next });
  };

  return (
    <div className="space-y-5">
      <Card>
        <PanelHeader
          title="音色模型"
          tags={["pth_path", "index_path"]}
          badge={<StructuralBadge />}
          aside={
            <Button
              variant="outline"
              size="sm"
              disabled={api.busy}
              onClick={() => void api.refreshModels()}
            >
              <RefreshCw />
              刷新
            </Button>
          }
        >
          切换权重会按同名规则自动匹配检索索引；变更属于结构性参数，运行中会自动重启音频流。
        </PanelHeader>
        <CardContent className="space-y-4">
          {/* Pairing summary strip, mirroring feature-realtime-voice.svg */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-slate-50/60 px-3 py-2.5 dark:bg-slate-900/40">
            <span className="font-mono text-[11px] text-foreground">
              {stem(config?.pth_path)}.pth
            </span>
            <ArrowRight
              className={cn(
                "h-3 w-3 shrink-0",
                matched ? "text-[#00D26A]" : "text-slate-400 dark:text-slate-500",
              )}
            />
            <span
              className={cn(
                "text-[10.5px]",
                matched ? "text-emerald-700 dark:text-emerald-400" : "text-slate-500 dark:text-slate-400",
              )}
            >
              {matched ? "自动匹配同名索引" : "未找到同名索引"}
            </span>
            <ArrowRight
              className={cn(
                "h-3 w-3 shrink-0",
                matched ? "text-[#00D26A]" : "text-slate-400 dark:text-slate-500",
              )}
            />
            <span
              className={cn(
                "font-mono text-[11px]",
                config?.index_path ? "text-foreground" : "text-slate-400 dark:text-slate-500",
              )}
            >
              {config?.index_path ? `${stem(config.index_path)}.index` : "可留空"}
            </span>
          </div>

          <SelectField
            label="推理权重"
            tag=".pth"
            value={config?.pth_path ?? ""}
            options={weightOptions}
            placeholder="未发现权重文件"
            disabled={api.busy || weightOptions.length === 0}
            onValueChange={handleWeight}
            note={
              matched
                ? "已按同名规则匹配到索引文件。"
                : "该权重没有同名索引；可选择其他索引，或保持「不使用索引」。"
            }
          />
          <SelectField
            label="检索索引"
            tag=".index"
            value={config?.index_path ? config.index_path : NO_INDEX}
            options={indexOptions}
            disabled={api.busy}
            onValueChange={handleIndex}
            note={
              config?.index_path
                ? "索引仅在与训练集同源的音色上有效，跨音色使用可能偏离目标。"
                : "当前未启用索引；index_rate 大于 0 时启动会报错。"
            }
          />

          <div className="h-px w-full bg-border/70" />

          <div className="grid grid-cols-3 gap-3">
            {[
              { label: "权重", value: `${weights.length} 个` },
              { label: "索引", value: `${indices.length} 个` },
              { label: "当前音色", value: stem(config?.pth_path) },
            ].map((item) => (
              <div key={item.label} className="min-w-0 space-y-0.5">
                <div className="text-[10px] text-slate-500 dark:text-slate-400">{item.label}</div>
                <div className="truncate font-mono text-[11.5px] text-foreground">{item.value}</div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <PanelHeader title="可用列表">仓库 assets 目录下已下载的全部模型文件。</PanelHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
              assets/weights
            </div>
            <div className="flex flex-wrap gap-1.5">
              {weights.length === 0 ? (
                <span className="text-[11px] text-slate-500 dark:text-slate-400">未发现 .pth 文件</span>
              ) : (
                weights.map((path) => {
                  const active = stem(path) === stem(config?.pth_path);
                  return (
                    <span
                      key={path}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full border px-2 py-[2px] font-mono text-[10.5px]",
                        active
                          ? "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-300"
                          : "border-border bg-slate-50 text-slate-500 dark:bg-slate-900/50 dark:text-slate-400",
                      )}
                    >
                      <Search className="h-2.5 w-2.5 opacity-60" />
                      {stem(path)}
                    </span>
                  );
                })
              )}
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
              assets/indices
            </div>
            <div className="flex flex-wrap gap-1.5">
              {indices.length === 0 ? (
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  未发现 .index 文件
                </span>
              ) : (
                indices.map((path) => {
                  const active = path === config?.index_path;
                  return (
                    <span
                      key={path}
                      className={cn(
                        "inline-flex items-center rounded-full border px-2 py-[2px] font-mono text-[10.5px]",
                        active
                          ? "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-300"
                          : "border-border bg-slate-50 text-slate-500 dark:bg-slate-900/50 dark:text-slate-400",
                      )}
                    >
                      {stem(path)}
                    </span>
                  );
                })
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
