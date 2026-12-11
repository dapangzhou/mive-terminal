import { ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";

import { GlassCard } from "@/components/ui/GlassCard";
import { PageHeader } from "@/components/ui/PageHeader";

/**
 * 敏感页面的统一权限提示。入口隐藏只是导航体验，真正拦人靠这里 + 服务端 operator 闸门。
 */
export function AdminOnlyNotice({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mx-auto max-w-xl">
      <PageHeader title={title} subtitle={subtitle ?? "登录后即可管理你的私人台账、资料库、提醒收件箱与个人研究数据。"} />
      <GlassCard className="p-6 text-center">
        <ShieldCheck className="mx-auto h-8 w-8 text-primary" />
        <h2 className="mt-2 text-base font-semibold">需要登录以访问 {title}</h2>
        <p className="mt-1 text-xs leading-6 text-muted-foreground">
          访客可以匿名浏览首页、复盘、资讯、产业研究等公开页面。登录或注册个人账号后，该页面将专属于你的隔离工作区。
        </p>
        <Link to="/login" className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/15 px-3.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/25">
          登录或注册账号 →
        </Link>
      </GlassCard>
    </div>
  );
}
