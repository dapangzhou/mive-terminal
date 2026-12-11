/**
 * 全局命令面板（Cmd+K / Ctrl+K / /）数据构建与检索纯逻辑。
 * 不直接导入 JSON，便于在 Node 单元测试中直接传入板块清单运行。
 */
import { NAV_SECTIONS, sectionPages, type NavIcon } from "./nav.ts";
import { marketOfSymbol, normalizeMarketSymbol } from "./marketSymbol.ts";

export interface PaletteSectorInput {
  key: string;
  label: string;
  icon?: string;
  tagline?: string;
  nodes?: string[];
}

export type PaletteCategory = "page" | "sector" | "site" | "action" | "symbol";

export type PaletteThemePref = "system" | "light" | "dark";

export interface PaletteItem {
  id: string;
  category: PaletteCategory;
  title: string;
  subtitle: string;
  keywords: string;
  to?: string;
  href?: string;
  external?: boolean;
  icon?: NavIcon;
  actionKind?: "theme" | "privacy" | "ai";
  themePref?: PaletteThemePref;
  badge?: string;
}

const ADMIN_PREFIXES = ["/my-stocks", "/calendar", "/inbox", "/my-reports", "/notes", "/settings", "/admin"];

const EXTRA_ROUTES = [
  { to: "/intel", title: "资讯雷达", subtitle: "新闻 / 公告 / 观点汇总与 AI 提炼", keywords: "intel zixun xinwen gonggao 资讯 新闻 公告" },
  { to: "/signals", title: "产业信号", subtitle: "GPU 租金 / 存储 / 产业链期货 / 宏观估值 / 问财", keywords: "signals xinhaoshuju gpu dram futures 产业信号 期货 有色 问财" },
] as const;

const EXTERNAL_SITES = [
  { href: "/global-news/latest.html", title: "全球新闻 · 最新简报", subtitle: "早晚报独立静态站点", keywords: "global news qqxinwen 全球新闻 早报 晚报" },
  { href: "/radar/latest.html", title: "美股雷达 · 最新盘面", subtitle: "美股盘面主线（红涨绿跌）", keywords: "us market radar meigu 美股雷达 纳指 标普" },
  { href: "/astock/", title: "A股盘中监控", subtitle: "全A实时广度与板块资金", keywords: "astock panzhong A股盘中 实时广度" },
  { href: "/close-review/latest.html", title: "收盘复盘 · 归档站点", subtitle: "15:35/18:45 定稿快照与历史归档", keywords: "close review shoupan 收盘复盘 归档" },
  { href: "/xuanxue/", title: "卜卦选股", subtitle: "易经八卦起卦 · 量化因子联动", keywords: "xuanxue bugua 卜卦选股 易经" },
] as const;

export function isAdminRoute(to: string): boolean {
  return ADMIN_PREFIXES.some((prefix) => to === prefix || to.startsWith(`${prefix}/`));
}

export function buildPaletteItems(opts: { isAdmin: boolean; isSignedIn?: boolean; sectors: PaletteSectorInput[] }): PaletteItem[] {
  const { isAdmin, isSignedIn = isAdmin, sectors } = opts;
  const items: PaletteItem[] = [];
  const seenRoutes = new Set<string>();

  for (const sec of NAV_SECTIONS) {
    for (const p of sectionPages(sec)) {
      if (p.newTab && p.href) continue;
      if (!isAdmin && (p.to === "/admin" || p.to.startsWith("/admin/"))) continue;
      if (!isSignedIn && isAdminRoute(p.to)) continue;
      if (seenRoutes.has(p.to)) continue;
      seenRoutes.add(p.to);
      items.push({
        id: `page:${p.to}`,
        category: "page",
        title: p.label,
        subtitle: sec.label === p.label ? "工作台页面" : `${sec.label} · 工作台页面`,
        keywords: `${p.label} ${sec.label} ${p.to}`,
        to: p.to,
        icon: p.icon,
        badge: "页面",
      });
    }
  }

  for (const r of EXTRA_ROUTES) {
    if (seenRoutes.has(r.to)) continue;
    seenRoutes.add(r.to);
    items.push({
      id: `page:${r.to}`,
      category: "page",
      title: r.title,
      subtitle: r.subtitle,
      keywords: r.keywords,
      to: r.to,
      badge: "页面",
    });
  }

  if (isAdmin) {
    items.push({
      id: "page:/admin",
      category: "page",
      title: "后台数据监控",
      subtitle: "访问与访客 / AI 用量 / 健康",
      keywords: "admin houtai 后台 监控",
      to: "/admin",
      badge: "管理员",
    });
  }

  for (const s of sectors) {
    const nodeText = (s.nodes ?? []).join(" ");
    items.push({
      id: `sector:${s.key}`,
      category: "sector",
      title: `${s.label}（产业研究）`,
      subtitle: s.tagline || "产业环节与分步研报提示词",
      keywords: `${s.label} ${s.key} ${s.tagline ?? ""} ${nodeText} 板块 产业`,
      to: `/sectors/${s.key}`,
      badge: "板块",
    });
  }

  for (const site of EXTERNAL_SITES) {
    items.push({
      id: `site:${site.href}`,
      category: "site",
      title: site.title,
      subtitle: site.subtitle,
      keywords: site.keywords,
      href: site.href,
      external: true,
      badge: "新标签",
    });
  }

  const actions: PaletteItem[] = [
    {
      id: "action:theme-system",
      category: "action",
      title: "切换主题：跟随系统",
      subtitle: "根据操作系统深浅色自动适配",
      keywords: "theme system dark light 主题 跟随系统 外观",
      actionKind: "theme",
      themePref: "system",
      badge: "动作",
    },
    {
      id: "action:theme-light",
      category: "action",
      title: "切换主题：浅色模式",
      subtitle: "高亮对比日间办公视图",
      keywords: "theme light baitian qianse 主题 浅色 日间",
      actionKind: "theme",
      themePref: "light",
      badge: "动作",
    },
    {
      id: "action:theme-dark",
      category: "action",
      title: "切换主题：深色模式",
      subtitle: "默认静默石墨深色数据台",
      keywords: "theme dark anse shense 主题 深色 夜间",
      actionKind: "theme",
      themePref: "dark",
      badge: "动作",
    },
    {
      id: "action:privacy",
      category: "action",
      title: "切换隐私遮罩模式",
      subtitle: "将持仓金额与股数遮蔽为 ••••（截图录屏保护）",
      keywords: "privacy mask yinsi 隐私 遮罩 录屏 截图",
      actionKind: "privacy",
      badge: "动作",
    },
    {
      id: "action:ai-assistant",
      category: "action",
      title: "打开 / 关闭当前页 AI 研究助手（⌘J）",
      subtitle: "唤起右侧研究助手抽屉或定位首页对话区",
      keywords: "ai agent assistant zhushou duihua 研究助手 对话",
      actionKind: "ai",
      badge: "AI",
    },
  ];

  return [...items, ...actions];
}

export function buildDirectSymbolActions(rawQuery: string): PaletteItem[] {
  const code = normalizeMarketSymbol(rawQuery.trim());
  if (!code) return [];
  const m = marketOfSymbol(code);
  const out: PaletteItem[] = [
    {
      id: `sym:research:${code}`,
      category: "symbol",
      title: `个股深挖：${code}`,
      subtitle: `打开 ${code}${m ? `（${m}）` : ""} K 线、财报前瞻、事件与研究报告`,
      keywords: code,
      to: `/research?symbol=${encodeURIComponent(code)}`,
      badge: "直达",
    },
  ];
  if (m === "CN") {
    out.push({
      id: `sym:debate:${code}`,
      category: "symbol",
      title: `多空辩论：${code}`,
      subtitle: `用同一份公开底稿发起 ${code} 正反方推演`,
      keywords: code,
      to: `/debate?symbol=${encodeURIComponent(code)}`,
      badge: "辩论",
    });
  }
  return out;
}

export function filterCommandItems(items: PaletteItem[], rawQuery: string, limit = 16): PaletteItem[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) {
    // 默认展示常用页面与站外子站
    return items.slice(0, limit);
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: { item: PaletteItem; score: number }[] = [];
  for (const item of items) {
    const titleL = item.title.toLowerCase();
    const subL = item.subtitle.toLowerCase();
    const kwL = item.keywords.toLowerCase();
    const full = `${titleL} ${subL} ${kwL}`;
    if (!tokens.every((t) => full.includes(t))) continue;
    let score = 0;
    if (titleL === q) score += 100;
    else if (titleL.startsWith(q)) score += 60;
    else if (titleL.includes(q)) score += 40;
    else if (subL.includes(q)) score += 20;
    else score += 10;
    if (item.category === "page") score += 5;
    scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.item);
}
