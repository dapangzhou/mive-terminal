import { useEffect, useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { backend } from "@/lib/backend";
import { onUpdateChanged, updateStatusText, type UpdateInfo } from "@/lib/update";

/** 设置页「版本信息」卡片：仅展示当前部署版本，不向外部检查更新或渲染外链。 */
export function UpdateSettingsCard() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    backend.update().then(setInfo).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
    return onUpdateChanged(setInfo);
  }, []);
  return (
    <GlassCard>
      <h3 className="mb-1 font-semibold">版本信息</h3>
      <p className="mb-2 text-xs text-muted-foreground">Mive Terminal 独立部署版本，不向外部检查更新。</p>
      {err && <p role="alert" className="mb-2 text-xs text-destructive">{err}</p>}
      {info && (
        <p className="text-xs text-muted-foreground">
          当前 v{info.current} · {updateStatusText(info)}
        </p>
      )}
    </GlassCard>
  );
}
