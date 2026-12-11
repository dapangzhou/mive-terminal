import { useSyncExternalStore } from "react";
import { subscribeWatch, watchSnapshot } from "@/lib/watchlist";

const EMPTY: string[] = [];

/** 自选代码的实时订阅：任何页面里的「加自选 / 移除」都会让用到它的页面立即更新。 */
export function useWatchCodes(): string[] {
  return useSyncExternalStore(
    subscribeWatch,
    () => watchSnapshot().codes,
    () => EMPTY,
  );
}
