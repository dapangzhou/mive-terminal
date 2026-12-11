import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * 列表/卡片的空状态：同一个图标位、同一行主文案、同一段说明。
 * 外层通常已经是 GlassCard，这里不再自带边框，避免卡片里再套一个框。
 */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  className,
}: {
  icon?: LucideIcon;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground", className)}>
      {Icon && <Icon className="h-7 w-7 text-muted-foreground" aria-hidden />}
      {title && <p className="font-medium text-foreground/85">{title}</p>}
      {children && <div className="max-w-xl text-xs leading-5 text-muted-foreground">{children}</div>}
      {action}
    </div>
  );
}
