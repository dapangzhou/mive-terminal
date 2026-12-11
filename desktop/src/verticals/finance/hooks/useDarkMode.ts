import { useCallback, useEffect, useState } from "react";

import { storageGet, storageRemove, storageSet } from "@/lib/storage";

export type ThemePref = "system" | "light" | "dark";

const MQ = "(prefers-color-scheme: dark)";

function readPref(): ThemePref {
  const saved = storageGet("vr-theme") || storageGet("news-theme");
  if (saved === "dark" || saved === "light") return saved;
  return "system";
}

function readSystemDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(MQ).matches;
}

// 工作台、报告页与卜卦页共用 `vr-theme`（兼容旧键 `news-theme`）。
// 默认状态「跟随系统」不写入存储；仅当用户主动锁定浅色/深色时写入，切回跟随系统时清除。
export function useDarkMode() {
  const [pref, setPrefState] = useState<ThemePref>(readPref);
  const [sysDark, setSysDark] = useState<boolean>(readSystemDark);

  const dark = pref === "dark" || (pref === "system" && sysDark);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("light", !dark);
    root.classList.toggle("dark", dark);
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.themePref = pref;

    let cs = document.querySelector('meta[name="color-scheme"]');
    if (!cs) {
      cs = document.createElement("meta");
      cs.setAttribute("name", "color-scheme");
      document.head.appendChild(cs);
    }
    cs.setAttribute("content", pref === "system" ? "light dark" : pref);

    const tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute("content", dark ? "#0e0f11" : "#f7f6f3");
  }, [dark, pref]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(MQ);
    const onChange = (e: MediaQueryListEvent) => setSysDark(e.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== "vr-theme" && e.key !== "news-theme") return;
      setPrefState(readPref());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setPref = useCallback((next: ThemePref) => {
    setPrefState(next);
    if (next === "system") {
      storageRemove("vr-theme");
      storageRemove("news-theme");
    } else {
      storageSet("vr-theme", next);
      storageSet("news-theme", next);
    }
  }, []);

  const toggle = useCallback(() => {
    const order: ThemePref[] = ["system", "light", "dark"];
    const next = order[(order.indexOf(pref) + 1) % order.length]!;
    setPref(next);
  }, [pref, setPref]);

  return { dark, pref, setPref, toggle };
}
