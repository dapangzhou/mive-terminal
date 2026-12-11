import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

/** 全站统一的个股入口：名称 / 代码都指向同一个「个股深挖」地址，提示文案也一致。 */
export function StockLink({
  symbol,
  children,
  className,
  title = "在个股深挖看走势、财报和研究",
}: {
  symbol: string;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <Link to={`/research?symbol=${encodeURIComponent(symbol)}`} title={title}
      className={cn("rounded hover:text-primary hover:underline", className)}>
      {children}
    </Link>
  );
}
