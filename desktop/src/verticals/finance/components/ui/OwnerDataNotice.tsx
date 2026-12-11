import { Info } from "lucide-react";
import { isSignedInRole, useAuth } from "@/lib/auth";

/** 多租户物理隔离提示：已登录用户数据独立保存在本人工作区。 */
export function OwnerDataNotice({ what }: { what: string }) {
  const auth = useAuth();
  const signedIn = isSignedInRole(auth.role);
  const actorLabel = auth.role === "admin"
    ? `管理员（${auth.admin_user || "admin"}）`
    : auth.user
      ? `${auth.user.display_name || auth.user.username}`
      : "已登录用户";
  return (
    <div role="note" className="mb-3 flex items-start gap-2 rounded-lg border border-primary/25 bg-primary/[0.06] p-3 text-[11px] leading-relaxed text-muted-foreground">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
      <p>
        {signedIn ? (
          <>
            <strong className="text-primary">私人隔离工作区：</strong>
            这页的<strong className="text-foreground">{what}</strong>专属于当前账号（<strong className="text-foreground">{actorLabel}</strong>），与其他账号物理隔离，不会跨账号共享。
          </>
        ) : (
          <>
            <strong className="text-primary">访客只读提示：</strong>
            这页的<strong className="text-foreground">{what}</strong>需要登录后使用个人专属空间。
            <span>{auth.ready ? "当前身份：访客。" : "正在确认登录身份。"}</span>
            请登录后建立自己的自选与研究记录，勿录入他人私密资料。
          </>
        )}
      </p>
    </div>
  );
}
