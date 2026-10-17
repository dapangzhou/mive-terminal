import { Info } from "lucide-react";

/**
 * 「这是**部署者**的数据」提示(2026-10-16 负责人决策:**维持公开**、不加登录 ⇒ 必须如实标注)。
 *
 * 🔴 本站公开、没有登录。自选 / 持仓 / 研报 / 研究记录 / 提醒这些是**部署者自己的台账** ——
 *    任何访客都能看到,也能往里新增;**删除类操作只对部署者开放**(公开部署防误删,见 api.ts 的 opDeny)。
 *    把它标在页面上,而不是只在文档里写:不然访客会以为那是"自己的数据",而部署者也不知道
 *    自己的持仓对所有人可见。
 */
export function OwnerDataNotice({ what }: { what: string }) {
  return (
    <div className="mb-3 flex items-start gap-2 rounded-lg border border-border/60 bg-muted/20 p-3 text-[11px] leading-relaxed text-muted-foreground">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
      <p>
        这页的<strong className="text-foreground">{what}</strong>是<strong className="text-foreground">部署者的数据</strong>：
        本站公开、没有登录，所以任何访客都能看到、也能新增；<strong className="text-foreground">删除</strong>只对部署者开放（公开部署防误删）。
        你自己的想法与笔记请记在自己的工具里，别写进来。
      </p>
    </div>
  );
}
