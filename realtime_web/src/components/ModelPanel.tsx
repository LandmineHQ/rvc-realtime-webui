import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { SelectField } from "@/components/fields";
import type { ApiState } from "@/hooks/useRealtimeApi";
import { cn } from "@/lib/utils";
import { RefreshCw, Search } from "lucide-react";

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
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div className="space-y-1">
            <CardTitle>音色模型</CardTitle>
            <CardDescription>
              切换权重会按同名规则自动匹配检索索引；变更属于结构性参数，运行中会自动重启音频流。
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={api.busy}
            onClick={() => void api.refreshModels()}
          >
            <RefreshCw />
            刷新
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <SelectField
            label="推理权重 (.pth)"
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
            label="检索索引 (.index)"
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

          <Separator />

          <div className="grid grid-cols-3 gap-3 text-[11px]">
            {[
              { label: "权重", value: `${weights.length} 个` },
              { label: "索引", value: `${indices.length} 个` },
              { label: "当前音色", value: stem(config?.pth_path) },
            ].map((item) => (
              <div key={item.label} className="space-y-0.5">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
                  {item.label}
                </div>
                <div className="truncate font-mono text-xs text-foreground">{item.value}</div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>可用列表</CardTitle>
          <CardDescription>仓库 assets 目录下已下载的全部模型文件。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
              assets/weights
            </div>
            <div className="flex flex-wrap gap-1.5">
              {weights.length === 0 ? (
                <span className="text-[11px] text-muted-foreground/70">未发现 .pth 文件</span>
              ) : (
                weights.map((path) => (
                  <span
                    key={path}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px]",
                      stem(path) === stem(config?.pth_path)
                        ? "border-primary/50 bg-primary/10 text-primary"
                        : "border-border/60 bg-secondary/40 text-muted-foreground",
                    )}
                  >
                    <Search className="h-2.5 w-2.5 opacity-60" />
                    {stem(path)}
                  </span>
                ))
              )}
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
              assets/indices
            </div>
            <div className="flex flex-wrap gap-1.5">
              {indices.length === 0 ? (
                <span className="text-[11px] text-muted-foreground/70">未发现 .index 文件</span>
              ) : (
                indices.map((path) => (
                  <span
                    key={path}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px]",
                      path === config?.index_path
                        ? "border-primary/50 bg-primary/10 text-primary"
                        : "border-border/60 bg-secondary/40 text-muted-foreground",
                    )}
                  >
                    {stem(path)}
                  </span>
                ))
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
