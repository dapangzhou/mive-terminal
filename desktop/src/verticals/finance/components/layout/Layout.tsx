import { useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigation } from "react-router-dom";
import {
  Activity, Bell, CalendarDays, Compass, CandlestickChart, ChevronsLeft, ChevronsRight, Eye, EyeOff, FileText, FlaskConical, Home, LayoutGrid, Library, ListFilter, Menu, X, Monitor, Search, Moon, Newspaper, NotebookPen, Radar, Settings, Star, Sun, ShieldCheck, Swords, Thermometer, Timer, UserRound, Wallet, BarChart3,
  Atom, BatteryCharging, BatteryFull, Bot, BrainCircuit, Cable, Car, CircuitBoard, Cpu, Database, Dna, Glasses, MemoryStick, Microchip, Pickaxe, Pill, Plane, Rocket, Shield, UtilityPole,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { isSignedInRole, useAuth } from "../../lib/auth";
import { BrandMark } from "@/components/ui/BrandMark";
import { AiPageProvider } from "../../../../core/ai/pageContext";
import { AdminOnlyNotice } from "@/components/ui/AdminOnlyNotice";
import { FinanceAiDock } from "@/components/ui/FinanceAiDock";
import { UpdateBanner } from "./UpdateBanner";
import { SiteAnnouncementBanner } from "./SiteAnnouncementBanner";
import { CommandPalette } from "@/components/CommandPalette";
import { useDarkMode } from "@/hooks/useDarkMode";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { storageGet, storageSet } from "@/lib/storage";
import { useAiRuntime } from "@/hooks/useAiRuntime";
import { useServerAi } from "@/hooks/useServerAi";
import { aiConnectionLabel } from "@/lib/aiConnection";
import { useNotifyUnread } from "@/hooks/useNotifyUnread";
import { NAV_SECTIONS, isGroup, navPageOf, navTitle, sectionHome, withSectors, type NavIcon, type NavSection } from "@/lib/nav";
import sectorsData from "@/data/sectors.json";

const ICONS: Record<NavIcon, LucideIcon> = {
  Home, Swords, Activity, Radar, Thermometer, LayoutGrid, CandlestickChart, FlaskConical, ListFilter, Star, Wallet, CalendarDays, Bell, Library, FileText, NotebookPen, Settings,
  Bot, Cpu, MemoryStick, Cable, CircuitBoard, Microchip, BatteryFull, Plane, Car, Pill,
  UtilityPole, Shield, Atom, Rocket, Dna, Pickaxe, BrainCircuit, Glasses, BatteryCharging, Database,
};

/** 一级栏目的展开按钮：实心三角，收起时朝下（点开往下展开），展开后朝上（点它收回）。 */
const Caret = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 10 10" aria-hidden="true" className={cn("h-2.5 w-2.5 transition-transform", open && "rotate-180")}>
    <path d="M1.5 3.25h7L5 7.5z" fill="currentColor" />
  </svg>
);

// 一级栏目的展开状态，按栏目名各存一个键。
// 🔴 键名带版本号（v3 = 2026-10 合并成两级之后）：旧版三个组（资讯雷达 / 产业信号 / 板块中心）的记忆不再适用。
//    没存过 = 跟着当前页走：当前页在这组里就展开，否则收起 —— 一打开先看到一层干净的总览。
const groupKey = (label: string) => `vr-nav3-${label}`;
const hasInbox = (s: NavSection) => s.pages.some((p) => p.to === "/inbox");
// 产业研究的二级接上各板块（名单和图标就是产业研究页读的那份）
const SECTIONS = withSectors(NAV_SECTIONS, sectorsData.sectors);
const PINNED_SECTIONS = SECTIONS.filter((s) => s.pinned);

const META_DESCRIPTIONS: Record<string, string> = {
  "/": "Mive Terminal：A股、美股、港股投研工作台，覆盖行情复盘、资讯、产业研究、个股分析、多空辩论与回测。",
  "/daily-review": "每日复盘：查看A股涨跌面、成交额、短线情绪、连板梯队、资金流向与中长线位置。",
  "/intel": "资讯雷达：聚合公开新闻、A股公告与事件概率，并支持 AI 要点提炼。",
  "/signals": "产业信号：跟踪GPU租金、存储、运价、宏观、调研与招聘等公开产业数据。",
  "/sectors": "产业研究：按板块拆解产业链环节，并给出逐步研究提示词。",
  "/research": "个股深挖：查看A股、港股、美股的K线、财报前瞻、事件回看与系统研究。",
  "/debate": "多空辩论：基于同一份公开资料，让多空双方立论并归纳分歧与验证清单。",
  "/backtest": "回测：用真实日线和交易规则验证策略假设，并查看收益、回撤与成本。",
  "/candidates": "候选池：按条件逐只核对自选、持仓或指数成分股，只排除不排名。",
};
const PRIVATE_ROUTE_PREFIXES = ["/my-stocks", "/calendar", "/inbox", "/my-reports", "/notes", "/settings", "/admin"];
/** 页面本身没有独立闸门的敏感页：由 Layout 统一拦，未确认身份前也不挂载页面，避免先请求数据再挡住。 */
const LAYOUT_GATED_PREFIXES = ["/my-stocks", "/calendar", "/inbox", "/my-reports", "/notes"];
/** 访客不显示的一级栏目（含个人台账 / 研究记录） */
const PRIVATE_NAV_LABELS = new Set(["我的股票", "资料库"]);

function upsertHeadMeta(key: "name" | "property", value: string, content: string): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${key}="${value}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(key, value);
    document.head.appendChild(el);
  }
  el.content = content;
}

export function Layout() {
  const { pathname } = useLocation();
  const auth = useAuth();
  const admin = auth.role === "admin";
  const signedIn = isSignedInRole(auth.role);
  const showPrivate = auth.ready && signedIn;
  const navSections = showPrivate ? SECTIONS : SECTIONS.filter((s) => !PRIVATE_NAV_LABELS.has(s.label));
  const mainSections = navSections.filter((s) => !s.pinned);
  const navigation = useNavigation();
  const aiRuntime = useAiRuntime();
  const serverAi = useServerAi();
  const aiRuntimeLabel = aiConnectionLabel(aiRuntime, serverAi);
  const { pref, setPref, toggle } = useDarkMode();
  const privacy = usePrivacyMode();
  const navRef = useRef<HTMLElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLButtonElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const closeMobileNav = () => {
    setMobileOpen(false);
    // The opener is inert until React commits the closed state.
    requestAnimationFrame(() => menuRef.current?.focus());
  };
  const [collapsed, setCollapsed] = useState(() => storageGet("vr-sidebar") === "collapsed");
  /** 用户点过的展开 / 收起（没点过的组跟着当前页走） */
  const [openGroups, setOpenGroups] = useState<Record<string, boolean | undefined>>(() =>
    Object.fromEntries(SECTIONS.filter(isGroup).map((s) => {
      const v = storageGet(groupKey(s.label));
      return [s.label, v === "open" ? true : v === "closed" ? false : undefined];
    })));
  const here = navPageOf(pathname, SECTIONS);
  const isOpen = (s: NavSection) => openGroups[s.label] ?? here?.section === s;
  const toggleGroup = (s: NavSection) => {
    const next = !isOpen(s);
    setOpenGroups((prev) => ({ ...prev, [s.label]: next }));
    storageSet(groupKey(s.label), next ? "open" : "closed");
  };
  /** 侧栏收成图标时，点一级图标在旁边弹出它的二级栏目 */
  const [flyout, setFlyout] = useState<{ label: string; top: number } | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const flyoutOpener = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    storageSet("vr-sidebar", collapsed ? "collapsed" : "expanded");
  }, [collapsed]);

  // 品牌区、「接入 AI」和底部链接固定，导航本身会滚动。窗口偏矮、二级栏目又展开时，
  // 当前页可能刚好落在可视区外 —— 路由变化后把当前项拉回视野。
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !active) return;
    const n = nav.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    const breathingRoom = 8;
    if (a.top < n.top + breathingRoom) nav.scrollTop -= n.top + breathingRoom - a.top;
    if (a.bottom > n.bottom - breathingRoom) nav.scrollTop += a.bottom - (n.bottom - breathingRoom);
  }, [pathname, collapsed]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const update = () => {
      setMobile(query.matches);
      setMobileOpen(false);
      if (query.matches && sidebarRef.current?.contains(document.activeElement)) {
        requestAnimationFrame(() => menuRef.current?.focus());
      }
    };
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => { setMobileOpen(false); setFlyout(null); }, [pathname]);
  // 弹出的二级栏目：打开时焦点进第一项；Escape 关掉并把焦点还给图标；点别处关掉
  useEffect(() => {
    if (!flyout) return;
    flyoutRef.current?.querySelector<HTMLElement>("a")?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); setFlyout(null); flyoutOpener.current?.focus(); }
    };
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!flyoutRef.current?.contains(t) && !flyoutOpener.current?.contains(t)) setFlyout(null);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("mousedown", down);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", down); };
  }, [flyout]);
  useEffect(() => {
    if (!mobileOpen || !mobile) return;
    sidebarRef.current?.querySelector<HTMLElement>("a,button")?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeMobileNav(); }
      if (event.key !== "Tab") return;
      const items = [...(sidebarRef.current?.querySelectorAll<HTMLElement>("a,button:not(:disabled)") ?? [])];
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [mobile, mobileOpen]);
  const compact = collapsed && !mobile;
  useEffect(() => { if (!compact) setFlyout(null); }, [compact]);
  const unread = useNotifyUnread(admin);
  // /login 不在导航树里，单独给个标题，避免顶栏出现「工作空间 / 工作空间」
  const currentTitle = pathname === "/login" ? "登录" : pathname === "/admin" ? "后台数据" : navTitle(pathname, SECTIONS);
  const gatedPath = LAYOUT_GATED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  // 窄屏：给“真的溢出”的表格加 .scroll-hint，才显示「左右滑动看全部列」。
  // 数据是异步到的，所以用 MutationObserver 兜住后渲染的表格，而不是只在挂载时量一次。
  useEffect(() => {
    const mark = () => {
      document.querySelectorAll<HTMLElement>(".overflow-x-auto").forEach((el) => {
        el.classList.toggle("scroll-hint", el.scrollWidth > el.clientWidth + 2);
      });
    };
    mark();
    let timer = 0;
    const debounced = () => { window.clearTimeout(timer); timer = window.setTimeout(mark, 200); };
    const mo = new MutationObserver(debounced);
    const root = document.querySelector("main");
    if (root) mo.observe(root, { childList: true, subtree: true });
    window.addEventListener("resize", debounced);
    return () => { mo.disconnect(); window.removeEventListener("resize", debounced); window.clearTimeout(timer); };
  }, [pathname]);


  useEffect(() => {
    const title = currentTitle && currentTitle !== "首页"
      ? `${currentTitle} · Mive Terminal`
      : "Mive Terminal · A股、美股、港股投研工作台";
    const description = META_DESCRIPTIONS[pathname] ??
      (currentTitle ? `${currentTitle}：Mive Terminal 线上投研工作台。` : "Mive Terminal 线上投研工作台。");
    const privatePage = PRIVATE_ROUTE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
    const robots = privatePage ? "noindex,nofollow,noarchive" : "index,follow";
    const canonical = `${window.location.origin}${pathname}`;
    document.title = title;
    upsertHeadMeta("name", "description", description);
    upsertHeadMeta("name", "robots", robots);
    upsertHeadMeta("property", "og:title", title);
    upsertHeadMeta("property", "og:description", description);
    upsertHeadMeta("property", "og:url", canonical);
    upsertHeadMeta("name", "twitter:title", title);
    upsertHeadMeta("name", "twitter:description", description);
    let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "canonical";
      document.head.appendChild(link);
    }
    link.href = canonical;
  }, [currentTitle, pathname]);

  /** 选中一个目的页：关掉弹出的二级；手机上关抽屉并把焦点交给正文。展开 / 收起组不走这里，抽屉不关。 */
  const picked = () => {
    setFlyout(null);
    if (mobile) { setMobileOpen(false); requestAnimationFrame(() => mainRef.current?.focus()); }
  };
  // 未读角标：「提醒」二级和它所在的「我的股票」一级都显示同一个数（组收起时也看得到）
  const unreadPill = (id: string) => unread > 0 && (
    <span id={id} className={compact ? "sr-only" : "ml-auto rounded-full bg-primary/15 px-1.5 text-[10px] font-medium leading-4 text-foreground tabular-nums"}>
      {compact ? `${unread} 条未读` : <>{unread > 99 ? "99+" : unread}<span className="sr-only"> 条未读</span></>}
    </span>
  );
  const unreadDot = unread > 0 && compact && <span aria-hidden="true" className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-primary" />;
  const linkBase = "workspace-nav-link flex min-w-0 items-center text-[13px] transition-colors";
  const idle = "text-muted-foreground hover:bg-muted/50 hover:text-foreground";

  const pageLinks = (s: NavSection, inFlyout: boolean) => s.pages.map(({ to, href, icon, label, newTab }) => {
    const PIcon = ICONS[icon];
    const inbox = to === "/inbox";
    const body = <>
      <PIcon className="h-3.5 w-3.5 shrink-0" /><span>{label}</span>
      {inbox && unread > 0 && <span id={inFlyout ? "nav-inbox-unread-flyout" : "nav-inbox-unread"}
        className="ml-auto rounded-full bg-primary/15 px-1.5 text-[10px] font-medium leading-4 text-foreground tabular-nums">
        {unread > 99 ? "99+" : unread}<span className="sr-only"> 条未读</span>
      </span>}
    </>;
    const cls = cn("workspace-nav-link flex items-center gap-2 px-2 py-1 text-xs", here?.page.to === to ? "font-medium" : "text-muted-foreground hover:bg-muted/40 hover:text-foreground");
    if (newTab) {
      return <a key={to} href={href ?? to} target="_blank" rel="noopener noreferrer" aria-label={`${label}（新标签打开）`} onClick={picked} className={cls}>{body}</a>;
    }
    return <Link key={to} to={to} aria-label={label} aria-current={here?.page.to === to ? "page" : undefined}
      aria-describedby={inbox && unread > 0 ? (inFlyout ? "nav-inbox-unread-flyout" : "nav-inbox-unread") : undefined}
      onClick={picked} className={cls}>{body}</Link>;
  });

  const renderSection = (s: NavSection) => {
    const Icon = ICONS[s.icon];
    const inSection = here?.section === s;
    if (!isGroup(s)) {
      const { to, href, label, newTab } = s.pages[0]!;
      const cls = cn(linkBase, compact ? "justify-center p-2" : "gap-2.5 px-2.5 py-1.5", inSection ? "font-medium" : idle);
      const body = <><span className="relative shrink-0"><Icon className="h-4 w-4" /></span>{!compact && <span>{label}</span>}</>;
      if (newTab) {
        return <a key={s.label} href={href ?? to} target="_blank" rel="noopener noreferrer"
          aria-label={`${label}（新标签打开）`} title={compact ? `${label}（新标签打开）` : undefined}
          onClick={picked} className={cls}>{body}</a>;
      }
      return <Link key={s.label} to={to} aria-label={label} aria-current={inSection ? "page" : undefined} title={compact ? label : undefined}
        onClick={picked} className={cls}>{body}</Link>;
    }
    const inbox = hasInbox(s);
    const describedBy = inbox && unread > 0 ? "nav-section-unread" : undefined;
    if (compact) {
      return <button key={s.label} type="button" aria-label={`${s.label}（打开二级栏目）`} title={s.label}
        aria-haspopup="true" aria-expanded={flyout?.label === s.label} aria-describedby={describedBy}
        data-section-active={inSection ? "closed" : undefined}
        onClick={(e) => {
          if (flyout?.label === s.label) { setFlyout(null); return; }
          flyoutOpener.current = e.currentTarget;
          setFlyout({ label: s.label, top: e.currentTarget.getBoundingClientRect().top });
        }}
        className={cn(linkBase, "w-full justify-center p-2", inSection ? "font-medium" : idle)}>
        <span className="relative shrink-0"><Icon className="h-4 w-4" />{inbox && unreadDot}</span>
        {inbox && unreadPill("nav-section-unread")}
      </button>;
    }
    const open = isOpen(s);
    return <div key={s.label}>
      <div className="flex items-center">
        {/* 一级文字进这组的总览页或第一个页面；旁边的三角只展开 / 收起，不跳页 */}
        <Link to={sectionHome(s)} aria-label={s.label} aria-describedby={describedBy} onClick={picked}
          aria-current={s.overview && here?.page.to === s.overview.to ? "page" : undefined}
          data-section-active={inSection ? (open ? "open" : "closed") : undefined}
          className={cn(linkBase, "flex-1 gap-2.5 px-2.5 py-1.5", inSection ? "font-medium" : idle)}>
          <span className="relative shrink-0"><Icon className="h-4 w-4" /></span><span>{s.label}</span>
          {s.listsSectors && <span className="ml-auto rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal tabular-nums text-muted-foreground">{s.pages.length}</span>}
          {inbox && unreadPill("nav-section-unread")}
        </Link>
        <button type="button" aria-label={`${open ? "收起" : "展开"}${s.label}的二级栏目`} aria-expanded={open} onClick={() => toggleGroup(s)}
          className="rounded p-1.5 text-muted-foreground hover:bg-muted/60 hover:text-foreground">
          <Caret open={open} />
        </button>
      </div>
      {open && <div className={cn("mb-1 mt-0.5 space-y-0.5 ml-[18px] border-l border-border pl-2", s.listsSectors && "max-h-60 overflow-y-auto pr-0.5")}>{pageLinks(s, false)}</div>}
    </div>;
  };
  const flyoutSection = flyout ? SECTIONS.find((s) => s.label === flyout.label) ?? null : null;

  return (
    <AiPageProvider>
      <a className="workspace-skip" href="#workspace-main" onClick={e => {
        e.preventDefault(); setMobileOpen(false);
        requestAnimationFrame(() => mainRef.current?.focus());
      }}>跳到内容</a>
      <div className="flex h-dvh overflow-hidden">
        {mobile && mobileOpen && <button className="fixed inset-0 z-40 bg-black/60" tabIndex={-1}
          aria-label="关闭导航遮罩" onClick={closeMobileNav} />}
        <aside ref={sidebarRef} aria-label="产品侧栏" className={cn(
          "workspace-sidebar z-50 flex shrink-0 flex-col",
          mobile ? (mobileOpen ? "fixed inset-y-0 left-0 w-[216px]" : "hidden") : compact ? "w-14" : "w-[216px]",
        )}>
          <div className={cn("border-b border-border", compact ? "p-3" : "px-4 py-3")}>
            <div className="flex items-center justify-between">
              <Link to="/" aria-label="Mive Terminal 首页" className="flex items-center gap-2.5">
                <BrandMark className="h-6 w-6 shrink-0 text-primary" />
                {!compact && <span className="workspace-brand text-base font-semibold tracking-tight">Mive <span className="text-primary">Terminal</span></span>}
              </Link>
              {mobile && <button aria-label="关闭导航" className="p-1" onClick={closeMobileNav}><X className="h-4 w-4" /></button>}
            </div>
            {!compact && <div data-ai-identity className="mt-1.5 space-y-0.5">
              <p className="text-[10px] leading-4 text-muted-foreground">A股、美股、港股的投研工作台</p>
              {signedIn && <Link to="/settings" data-testid="ai-runtime-badge" title={aiRuntimeLabel} className="flex h-10 min-w-0 items-start gap-1 text-[10px] leading-5 text-muted-foreground hover:text-primary">
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-primary" /><span className="line-clamp-2 min-w-0">{aiRuntimeLabel}</span>
              </Link>}
            </div>}
          </div>
          <nav ref={navRef} aria-label="原产品板块导航" className={cn("min-h-0 flex-1 space-y-0.5 overflow-auto py-2", compact ? "px-1.5" : "px-2")}>
                        {mainSections.slice(0, 1).map(renderSection)}
            {!compact && <p className="px-2.5 pb-0.5 pt-2 text-[10px] font-semibold tracking-wider text-muted-foreground">独立实时站点</p>}
            <a href="/global-news/latest.html" target="_blank" rel="noopener noreferrer"
              aria-label="全球新闻（新标签打开）" title={compact ? "全球新闻" : undefined} data-testid="nav-global-news"
              className={cn(linkBase, compact ? "justify-center p-2" : "gap-2.5 px-2.5 py-1.5", idle)}>
              <span className="relative shrink-0"><Newspaper className="h-4 w-4" /></span>
              {!compact && <span>全球新闻</span>}
            </a>
            <a href="/radar/latest.html" target="_blank" rel="noopener noreferrer"
              aria-label="美股盘面雷达（新标签打开）" title={compact ? "美股雷达" : undefined} data-testid="nav-us-radar"
              className={cn(linkBase, compact ? "justify-center p-2" : "gap-2.5 px-2.5 py-1.5", idle)}>
              <span className="relative shrink-0"><Radar className="h-4 w-4" /></span>
              {!compact && <span>美股雷达</span>}
            </a>
            <a href="/astock/" target="_blank" rel="noopener noreferrer"
              aria-label="A股盘中监控（新标签打开）" title={compact ? "A股盘中" : undefined} data-testid="nav-astock"
              className={cn(linkBase, compact ? "justify-center p-2" : "gap-2.5 px-2.5 py-1.5", idle)}>
              <span className="relative shrink-0"><Timer className="h-4 w-4" /></span>
              {!compact && <span>A股盘中</span>}
            </a>
            <a href="/xuanxue/" target="_blank" rel="noopener noreferrer"
              aria-label="卜卦选股（新标签打开）" title={compact ? "卜卦选股" : undefined} data-testid="nav-xuanxue"
              className={cn(linkBase, compact ? "justify-center p-2" : "gap-2.5 px-2.5 py-1.5", idle)}>
              <span className="relative shrink-0"><BrainCircuit className="h-4 w-4" /></span>
              {!compact && <span>卜卦选股</span>}
            </a>
            {!compact && <p className="px-2.5 pb-0.5 pt-2.5 text-[10px] font-semibold tracking-wider text-muted-foreground">投研工作流</p>}
            {mainSections.slice(1).map(renderSection)}
          </nav>
          {/* 接入 AI 固定在导航下面，不随导航滚动；已登录账号可用，访客隐藏 */}
          {signedIn && <div className={cn("border-t border-border py-1.5", compact ? "px-1.5" : "px-2")}>{PINNED_SECTIONS.map(renderSection)}</div>}
          {flyoutSection && compact && (
            <div ref={flyoutRef} role="group" aria-label={`${flyoutSection.label}的二级栏目`}
              style={{ top: Math.max(8, Math.min(flyout!.top, window.innerHeight - 48 * flyoutSection.pages.length - 56)) }}
              className="glass fixed left-[60px] z-50 max-h-[calc(100dvh-16px)] w-44 space-y-0.5 overflow-y-auto border border-border bg-card p-1.5 shadow-lg">
              {flyoutSection.overview
                ? <Link to={flyoutSection.overview.to} onClick={picked} aria-current={here?.page.to === flyoutSection.overview.to ? "page" : undefined}
                    className="block rounded px-2 pb-1 text-[11px] font-medium text-muted-foreground hover:text-foreground">{flyoutSection.label}</Link>
                : <p className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">{flyoutSection.label}</p>}
              {pageLinks(flyoutSection, true)}
            </div>
          )}
          <div className={cn("border-t border-border", compact ? "p-1.5" : "px-3 py-2")}>
            <div className={cn("flex items-center text-muted-foreground", compact ? "justify-center" : "justify-end")}>
              {!mobile && <button onClick={() => setCollapsed(!collapsed)} aria-label={compact ? "展开侧栏" : "收起侧栏"} title={compact ? "展开侧栏" : "收起侧栏"}>
                {compact ? <ChevronsRight className="h-3.5 w-3.5" /> : <ChevronsLeft className="h-3.5 w-3.5" />}
              </button>}
            </div>
          </div>
        </aside>
        <div inert={mobile && mobileOpen} className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="workspace-topbar flex h-11 print:hidden shrink-0 items-center justify-between gap-3 px-4 md:px-5">
            <div className="flex min-w-0 items-center gap-2 text-[13px]">
              <button ref={menuRef} aria-label="打开导航" onClick={() => setMobileOpen(true)} className="inline-flex h-11 w-11 items-center justify-center md:hidden"><Menu className="h-4 w-4" /></button>
              <span className="hidden text-muted-foreground sm:inline">工作空间 /</span><strong className="truncate font-semibold">{currentTitle}</strong>
            </div>
            <div className="flex items-center gap-1.5" style={{ marginRight: "var(--ai-trigger-space, 0px)" }}>
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="打开全局命令面板（Cmd+K 或 /）"
                title="全局快搜与导航（Cmd+K / Ctrl+K / /）"
                data-testid="cmd-palette-trigger"
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <Search className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">快搜</span>
                <kbd className="hidden rounded border border-border/80 bg-background/70 px-1 font-mono text-[10px] md:inline">⌘K</kbd>
              </button>
              <AdminLink />
              <AuthChip />
              <span className="hidden text-[10px] text-muted-foreground lg:inline">线上投研工作台 · 红涨绿跌</span>
              <button onClick={privacy.toggle} aria-pressed={privacy.on}
                aria-label={privacy.on ? "关闭隐私模式" : "打开隐私模式"}
                title={privacy.on
                  ? "隐私模式已打开：金额、股数显示成 ••••。点一下恢复显示"
                  : "隐私模式：录屏、截图前打开，金额和股数显示成 ••••，百分比照常。只遮屏幕显示，不影响计算和发给 AI 的内容；对话按措辞识别，个别说法可能遮不到"}
                className={cn("inline-flex h-11 w-11 items-center justify-center rounded hover:bg-muted md:h-7 md:w-7", privacy.on ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
                {privacy.on ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
              <div className="hidden items-center rounded-md border border-border/70 bg-muted/40 p-0.5 md:inline-flex" role="radiogroup" aria-label="界面主题">
                {(
                  [
                    { key: "system", label: "跟随系统", Icon: Monitor },
                    { key: "light", label: "浅色主题", Icon: Sun },
                    { key: "dark", label: "深色主题", Icon: Moon },
                  ] as const
                ).map(({ key, label, Icon }) => (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={pref === key}
                    aria-label={label}
                    title={label}
                    onClick={() => setPref(key)}
                    className={cn(
                      "inline-flex h-6 w-6 items-center justify-center rounded transition-colors",
                      pref === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={toggle}
                aria-label={`主题：${pref === "system" ? "跟随系统" : pref === "light" ? "浅色" : "深色"}（点击切换）`}
                title={`主题：${pref === "system" ? "跟随系统" : pref === "light" ? "浅色" : "深色"}（点击切换）`}
                className="inline-flex h-11 w-11 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
              >
                {pref === "system" ? <Monitor className="h-4 w-4" /> : pref === "light" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            </div>
          </header>
          <UpdateBanner />
          <main ref={mainRef} id="workspace-main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto pb-16 md:pb-0 print:overflow-visible print:pb-0">
            <SiteAnnouncementBanner />
            <div className="workspace-content" aria-busy={navigation.state !== "idle"}>
              {navigation.state !== "idle" && <p role="status" className="mb-3 text-sm text-muted-foreground">正在打开页面…</p>}
              {gatedPath && !auth.ready
                ? <p role="status" className="p-4 text-sm text-muted-foreground">正在确认身份…</p>
                : gatedPath && !signedIn
                  ? <AdminOnlyNotice title={currentTitle} subtitle="登录后即可使用私人自选、持仓、提醒、资料库与研究笔记；数据按账号物理隔离存储。" />
                  : <Outlet />}
            </div>
          </main>
          <nav
            aria-label="移动端快捷导航"
            className="fixed inset-x-0 bottom-0 z-30 flex h-14 items-center justify-around border-t border-border bg-card/95 px-2 pb-[env(safe-area-inset-bottom)] md:hidden print:hidden"
          >
            <Link
              to="/"
              aria-current={pathname === "/" ? "page" : undefined}
              className={cn(
                "flex flex-col items-center justify-center gap-0.5 rounded px-3 py-1 text-[10px]",
                pathname === "/" ? "text-primary font-semibold" : "text-muted-foreground",
              )}
            >
              <Home className="h-4 w-4" />
              <span>首页</span>
            </Link>
            <Link
              to="/daily-review"
              aria-current={pathname.startsWith("/daily-review") ? "page" : undefined}
              className={cn(
                "flex flex-col items-center justify-center gap-0.5 rounded px-3 py-1 text-[10px]",
                pathname.startsWith("/daily-review") ? "text-primary font-semibold" : "text-muted-foreground",
              )}
            >
              <Activity className="h-4 w-4" />
              <span>复盘</span>
            </Link>
            <Link
              to={signedIn ? "/my-stocks" : "/sectors"}
              aria-current={pathname.startsWith(signedIn ? "/my-stocks" : "/sectors") ? "page" : undefined}
              className={cn(
                "flex flex-col items-center justify-center gap-0.5 rounded px-3 py-1 text-[10px]",
                pathname.startsWith(signedIn ? "/my-stocks" : "/sectors") ? "text-primary font-semibold" : "text-muted-foreground",
              )}
            >
              {signedIn ? <Star className="h-4 w-4" /> : <Compass className="h-4 w-4" />}
              <span>{signedIn ? "自选" : "产业"}</span>
            </Link>
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex flex-col items-center justify-center gap-0.5 rounded px-3 py-1 text-[10px] text-muted-foreground"
            >
              <Search className="h-4 w-4" />
              <span>快搜</span>
            </button>
          </nav>
        </div>
        <div className="print:hidden" inert={mobile && mobileOpen}>{pathname !== "/" && <FinanceAiDock />}</div>
        <CommandPalette
          open={paletteOpen}
          onOpen={() => setPaletteOpen(true)}
          onClose={() => setPaletteOpen(false)}
          isAdmin={admin}
          isSignedIn={signedIn}
          onSetTheme={setPref}
          onTogglePrivacy={privacy.toggle}
        />
      </div>
    </AiPageProvider>
  );
}

/** 后台数据入口只给管理员看；服务端另有管理员 cookie 闸门，藏入口不是权限本身。 */
function AdminLink() {
  const auth = useAuth();
  if (auth.role !== "admin") return null;
  return (
    <Link to="/admin" aria-label="后台数据" data-testid="admin-link"
      title="管理员后台数据：访问与访客、AI 用量、研究运行、服务器健康"
      className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-primary hover:bg-muted">
      <BarChart3 className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">后台数据</span>
    </Link>
  );
}

/** 顶栏身份：访客 / 管理员。点一下进 /login 切换。 */
function AuthChip() {
  const auth = useAuth();
  const admin = auth.role === "admin";
  const user = auth.role === "user";
  const label = admin
    ? "管理员"
    : user
      ? (auth.user?.display_name || auth.user?.username || "我的账号")
      : "登录 / 注册";
  const title = admin
    ? `当前身份：管理员（${auth.admin_user}）。点击进入账号中心`
    : user
      ? `当前账号：${auth.user?.display_name || auth.user?.username || ""}。点击管理资料、密码与额度`
      : "当前身份：访客。点击登录或注册个人账号";
  return (
    <Link to="/login" aria-label={admin ? "管理员已登录" : user ? "账号中心" : "登录或注册"} data-testid="auth-chip"
      title={title}
      className={cn("inline-flex max-w-[140px] items-center gap-1 truncate rounded px-1.5 py-1 text-[11px] hover:bg-muted",
        (admin || user) ? "text-primary font-medium" : "text-muted-foreground hover:text-foreground")}>
      {admin ? <ShieldCheck className="h-3.5 w-3.5 shrink-0" /> : <UserRound className="h-3.5 w-3.5 shrink-0" />}
      <span className="hidden truncate sm:inline">{label}</span>
    </Link>
  );
}
