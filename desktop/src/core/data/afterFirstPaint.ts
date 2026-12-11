/** 非关键提示等首屏绘制后再读；卸载时取消，StrictMode 不产生第二条请求。 */
export function afterFirstPaint(work: () => void, delayMs = 1500): () => void {
  let cancelled = false;
  let idleId: number | undefined;
  const timer = globalThis.setTimeout(() => {
    if (cancelled) return;
    if (typeof globalThis.requestIdleCallback === "function") {
      idleId = globalThis.requestIdleCallback(() => { if (!cancelled) work(); }, { timeout: 1500 });
    } else {
      work();
    }
  }, delayMs);
  return () => {
    cancelled = true;
    globalThis.clearTimeout(timer);
    if (idleId !== undefined && typeof globalThis.cancelIdleCallback === "function") globalThis.cancelIdleCallback(idleId);
  };
}
