import { useSyncExternalStore } from "react";
import { subscribeWatch, watchSnapshot, type WatchSnapshot } from "@/lib/watchlist";

/** 首页等首屏组件用它订阅自选水合结果；首帧先显示骨架，拿到台账后原地更新。 */
export function useWatchState(): WatchSnapshot {
  return useSyncExternalStore(subscribeWatch, watchSnapshot, watchSnapshot);
}
