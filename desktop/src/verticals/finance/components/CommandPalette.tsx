import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowUpRight, Command, Search, Sparkles, X } from "lucide-react";
import sectorsData from "@/data/sectors.json";
import { backend } from "@/lib/backend";
import { MARKET_TAG, parseSearch, type SymbolMatch } from "@/lib/symbolSearch";
import {
  buildDirectSymbolActions,
  buildPaletteItems,
  filterCommandItems,
  type PaletteItem,
  type PaletteThemePref,
} from "@/lib/commandPalette";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  isAdmin: boolean;
  isSignedIn?: boolean;
  onSetTheme: (pref: PaletteThemePref) => void;
  onTogglePrivacy: () => void;
}

interface PaletteRow {
  key: string;
  title: string;
  subtitle: string;
  badge: string;
  external?: boolean;
  debateTo?: string;
  run: () => void;
}

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function CommandPalette({ open, onOpen, onClose, isAdmin, isSignedIn = isAdmin, onSetTheme, onTogglePrivacy }: Props) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [symMatches, setSymMatches] = useState<SymbolMatch[]>([]);
  const [symLoading, setSymLoading] = useState(false);

  const staticItems = useMemo(
    () => buildPaletteItems({ isAdmin, isSignedIn, sectors: sectorsData.sectors }),
    [isAdmin, isSignedIn],
  );

  // 全局快捷键：Cmd+K / Ctrl+K 或非输入状态按 "/"
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) onClose();
        else onOpen();
        return;
      }
      if (!open && e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditableTarget(e.target)) {
        e.preventDefault();
        onOpen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpen, onClose]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSymMatches([]);
      setSymLoading(false);
      setSelectedIdx(0);
      return;
    }
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // 防抖异步检索个股（输入>=2字符时）
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      setSymMatches([]);
      setSymLoading(false);
      return;
    }
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      setSymLoading(true);
      backend
        .runTool<unknown>("search", { query: q }, ac.signal)
        .then((out) => {
          if (ac.signal.aborted) return;
          const r = parseSearch(out);
          setSymMatches(r.ok ? r.matches.slice(0, 6) : []);
        })
        .catch(() => {
          if (!ac.signal.aborted) setSymMatches([]);
        })
        .finally(() => {
          if (!ac.signal.aborted) setSymLoading(false);
        });
    }, 280);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [open, query]);

  const rows = useMemo<PaletteRow[]>(() => {
    const out: PaletteRow[] = [];
    const executeItem = (item: PaletteItem) => {
      if (item.external && item.href) {
        window.open(item.href, "_blank", "noopener,noreferrer");
      } else if (item.to) {
        navigate(item.to);
      } else if (item.actionKind === "theme" && item.themePref) {
        onSetTheme(item.themePref);
      } else if (item.actionKind === "privacy") {
        onTogglePrivacy();
      } else if (item.actionKind === "ai") {
        if (pathname === "/") {
          const el = document.querySelector<HTMLTextAreaElement>("#home-agent textarea");
          el?.scrollIntoView({ behavior: "smooth", block: "center" });
          el?.focus();
        } else {
          window.dispatchEvent(new CustomEvent("vr-ai-dock-toggle"));
        }
      }
      onClose();
    };

    for (const s of buildDirectSymbolActions(query)) {
      out.push({
        key: s.id,
        title: s.title,
        subtitle: s.subtitle,
        badge: s.badge ?? "代码",
        run: () => executeItem(s),
      });
    }

    for (const m of symMatches) {
      out.push({
        key: `remote:${m.symbol}`,
        title: `${m.name} (${m.symbol})`,
        subtitle: `${MARKET_TAG[m.market]}${m.board ? ` · ${m.board}` : ""} · 进入个股深挖`,
        badge: MARKET_TAG[m.market],
        debateTo: m.market === "CN" ? `/debate?symbol=${encodeURIComponent(m.symbol)}` : undefined,
        run: () => {
          navigate(`/research?symbol=${encodeURIComponent(m.symbol)}`);
          onClose();
        },
      });
    }

    for (const item of filterCommandItems(staticItems, query, 14)) {
      out.push({
        key: item.id,
        title: item.title,
        subtitle: item.subtitle,
        badge: item.badge ?? "跳转",
        external: item.external,
        run: () => executeItem(item),
      });
    }

    return out;
  }, [query, symMatches, staticItems, navigate, pathname, onSetTheme, onTogglePrivacy, onClose]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, symMatches.length]);

  if (!open) return null;

  const activeIndex = rows.length === 0 ? -1 : Math.min(selectedIdx, rows.length - 1);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-3 pt-[10vh] print:hidden"
      role="dialog"
      aria-modal="true"
      aria-label="全局命令与标的快搜"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
        <div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-primary" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (rows.length > 0) setSelectedIdx((i) => (i + 1) % rows.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (rows.length > 0) setSelectedIdx((i) => (i - 1 + rows.length) % rows.length);
              } else if (e.key === "Enter" && activeIndex >= 0 && rows[activeIndex]) {
                e.preventDefault();
                rows[activeIndex].run();
              }
            }}
            placeholder="输入股票代码/拼音/名称（如 600519、铜、AAPL）或功能板块…"
            aria-label="全局搜索输入框"
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {symLoading && <span className="text-[11px] text-muted-foreground">检索中…</span>}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭命令面板"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-1.5">
          {rows.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-muted-foreground">
              没有找到匹配的页面、板块或动作；直接输入股票代码（如 600519、00700.HK、NVDA）可直接跳转。
            </p>
          ) : (
            <ul role="listbox" aria-label="搜索结果" className="space-y-0.5">
              {rows.map((r, idx) => {
                const active = idx === activeIndex;
                return (
                  <li
                    key={r.key}
                    role="option"
                    aria-selected={active}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs transition-colors",
                      active ? "bg-primary/15 text-foreground" : "text-foreground/90 hover:bg-muted/60",
                    )}
                  >
                    <button
                      type="button"
                      onClick={r.run}
                      className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 font-medium">
                          <span className="truncate">{r.title}</span>
                          {r.external && <ArrowUpRight className="h-3 w-3 shrink-0 text-muted-foreground" />}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">{r.subtitle}</span>
                      </span>
                      <span className="shrink-0 rounded border border-border/70 bg-background/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {r.badge}
                      </span>
                    </button>
                    {r.debateTo && (
                      <button
                        type="button"
                        onClick={() => {
                          navigate(r.debateTo!);
                          onClose();
                        }}
                        className="shrink-0 rounded border border-primary/30 px-2 py-0.5 text-[10px] text-primary hover:bg-primary/10"
                      >
                        辩论
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border/70 bg-muted/30 px-3.5 py-1.5 text-[10px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Command className="h-3 w-3" /> ↑↓ 选择 · Enter 确认 · Esc 关闭
          </span>
          <span className="inline-flex items-center gap-1">
            <Sparkles className="h-3 w-3 text-primary" /> 支持 A / 港 / 美代码直达
          </span>
        </div>
      </div>
    </div>
  );
}
