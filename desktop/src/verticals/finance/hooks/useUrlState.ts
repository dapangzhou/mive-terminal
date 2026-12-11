import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";

/**
 * 页面级状态写进地址栏：刷新、后退、从别处带链接回来都还在。
 *
 * 读用 `useLocation()`、写用 `navigate()`：同一条路由只换查询参数时，
 * `useSearchParams()` 的读值在个别跳转里会慢一拍（实测点自选行后地址已变、组件读到的仍是旧值），
 * 直接用 location 作为唯一事实源就不会出现“地址变了、界面没变”。
 *
 * - `fallback` 是默认值；等于默认值时把参数删掉，地址保持干净。
 * - 默认 `replace`，只有真正“换了一屏”的地方（如个股选股）才传 `replace: false`。
 */
function useSearchWriter() {
  const location = useLocation();
  const navigate = useNavigate();
  return useCallback((next: URLSearchParams, replace: boolean) => {
    const search = next.toString();
    navigate(
      { pathname: location.pathname, search: search ? `?${search}` : "", hash: location.hash },
      { replace },
    );
  }, [location.pathname, location.hash, navigate]);
}

export function useUrlState<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
  options?: { replace?: boolean },
) {
  const location = useLocation();
  const write = useSearchWriter();
  const raw = new URLSearchParams(location.search).get(key);
  const value = (allowed as readonly string[]).includes(raw ?? "") ? (raw as T) : fallback;
  const set = useCallback((next: T, opts?: { replace?: boolean }) => {
    const p = new URLSearchParams(location.search);
    if (next === fallback) p.delete(key);
    else p.set(key, next);
    write(p, opts?.replace ?? options?.replace ?? true);
  }, [key, fallback, location.search, options?.replace, write]);
  return [value, set] as const;
}

/** 多选筛选（如事件日历显示哪几类）：逗号分隔写进地址；空字符串表示“一类都没选”，和默认值区分开。 */
export function useUrlCsvState<T extends string>(
  key: string,
  fallback: readonly T[],
  allowed: readonly T[],
  options?: { replace?: boolean },
) {
  const location = useLocation();
  const write = useSearchWriter();
  const raw = new URLSearchParams(location.search).get(key);
  const parsed = raw === null
    ? null
    : raw.split(",").filter((x): x is T => (allowed as readonly string[]).includes(x));
  const value = parsed ?? fallback;
  const fallbackKey = fallback.join(",");
  const set = useCallback((next: readonly T[], opts?: { replace?: boolean }) => {
    const dedup = [...new Set(next)];
    const p = new URLSearchParams(location.search);
    if (dedup.join(",") === fallbackKey) p.delete(key);
    else p.set(key, dedup.join(","));
    write(p, opts?.replace ?? options?.replace ?? true);
  }, [key, fallbackKey, location.search, options?.replace, write]);
  return [value, set] as const;
}

/** 任意字符串参数（如自选里选中的股票代码）：没有允许值列表，空值就从地址里删掉。 */
export function useUrlParam(key: string, options?: { replace?: boolean }) {
  const location = useLocation();
  const write = useSearchWriter();
  const value = new URLSearchParams(location.search).get(key) ?? "";
  const set = useCallback((next: string | null, opts?: { replace?: boolean }) => {
    const p = new URLSearchParams(location.search);
    if (!next) p.delete(key);
    else p.set(key, next);
    write(p, opts?.replace ?? options?.replace ?? true);
  }, [key, location.search, options?.replace, write]);
  return [value, set] as const;
}
