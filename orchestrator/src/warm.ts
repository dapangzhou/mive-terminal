/**
 * **后台预取(保热)**:把"页面真的读过的"快照在时效内反复刷一遍,让"打开网页就有存档"成立。
 *
 * 为什么要有它:快照层默认读上次的结果(见 snapshot.ts),但**端点的时效上限**(`cache_max_age_sec`)
 * 让存档过了点就不算数 —— 于是每位访问者打开页面都要自己等一次真取数:资讯雷达 12 个赛道
 * 各抓一轮公开源要 20-40 秒,复盘页十几个块冷路径要几十秒。页面本身已经"先给存档、后台再刷"
 * (见 desktop 的 useArchiveThenRefresh),但**存档得先在**,而且越新越好。
 *
 * 三条判据:
 *  🔴 **只保热真被读过的快照**。不声明一份"要预取的端点清单" —— 那份清单迟早与页面实际读的东西
 *     漂移(页面的参数、业务日注入都在垂类与 Core 里),而漂移的表现是"预取了一堆没人看的,
 *     用户看的那个没预取"。读什么就热什么,是唯一不会漂的判据。
 *  🔴 **预取自己的取数不算"读"**。否则一条条目会被自己一次次刷新,永远不过期 ——
 *     预取器就变成了"无人访问也在猛打数据源"。没人读满 `IDLE_MS` 就不再刷。
 *  🔴 **节奏跟着端点时效走**(`0.8 × cap`),并且**已经比节奏更新就不取**:访问者刚点过刷新时,
 *     预取不再来一次重复取数。
 *
 * 环境变量 `VRA_WARM` 是基准节奏(秒):**不设 = 不启用**(桌面/本机用户不该被后台偷偷取数),
 * 公开部署在 `/etc/vibe-research.env` 里设(见 deploy/README.md)。0 = 关。
 */
import { readSnapshot } from "./snapshot.ts";

/** 热条目在"没人读"之后还能活多久:跨一个周末(约 66 小时)仍算热,再没人看就退出 */
export const WARM_IDLE_MS = 72 * 3600_000;
/** 预取节奏的边界:最快 45 秒(端点时效 60 秒的,取 48 秒),最慢 30 分钟 */
export const WARM_MIN_SECONDS = 45;
export const WARM_MAX_SECONDS = 1800;
/** 热条目上限:超出丢最久没被读的(防止被人用任意参数读出无限条目) */
export const WARM_MAX_ENTRIES = 400;
/** 两次预取取数之间至少隔多久(对上游的礼节:别把预取连成一串猛打) */
export const WARM_GAP_MS = 1000;

/**
 * 基准节奏(秒):环境变量 `VRA_WARM`。
 * 🔴 **不设 = 不启用**。预取是**公开部署**的运维能力(访问者来了就有存档可用);
 *    桌面/本机用户不该被后台偷偷持续取数(流量、上游礼节都由使用者自己掌控),
 *    要开就显式设。`0` 也当关。
 */
export function warmBaseSec(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env.VRA_WARM ?? "").trim();
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export interface WarmRead {
  key: string;
  endpoint: string;
  symbol: string;
  args: Record<string, unknown>;
  /** 端点声明的时效上限(秒)。0 = 从不缓存,那种端点不预取(读存档也不用,见 snapshot.ts) */
  capSec: number | null;
}

export interface WarmEntry extends WarmRead {
  reads: number;
  lastReadAt: number;
  nextAt: number;
  ok: number;
  fail: number;
  lastMs: number;
  lastError: string;
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * 预取节奏:跟着端点时效走,留 20% 余量。
 * `capSec` 为空(端点没声明上限)= 用基准节奏;0(从不缓存)= **不预取**(null)。
 */
export function warmIntervalSec(capSec: number | null, baseSec: number): number | null {
  if (capSec === 0) return null;
  const raw = capSec === null ? baseSec : Math.round(capSec * 0.8);
  return Math.min(Math.max(raw, WARM_MIN_SECONDS), WARM_MAX_SECONDS);
}

/** 热条目表。按数据根隔离(与快照内存层同一个口径:测试与多数据根不互相污染)
 *  ⚠️ **表在内存里**:重启 API 后从零开始(下一次有人读页面 / 跑 `apply-warm.sh --seed` 就回来了);
 *    盘上的存档不受影响 —— 重启后页面照样"打开就有存档",只是那几份暂时没人替它保鲜。 */
const hot = new Map<string, WarmEntry>();

/** 测试用:清空热条目表 */
export function resetWarm(): void {
  hot.clear();
}

const holder = (dataRoot: string, key: string): string => `${dataRoot}\u0000${key}`;

/**
 * 记一次"真读"(由 service.fetchEndpoint 在每次真取数/读快照时调,预取器自己的调用不算)。
 * 已存在就只更新 reads / lastReadAt;首次出现时排到"一个节奏之后"再预取(这次调用自己刚取过)。
 */
export function noteRead(dataRoot: string, read: WarmRead, now = Date.now()): WarmEntry | null {
  const interval = warmIntervalSec(read.capSec, 600);
  if (interval === null) return null;               // 从不缓存的端点:没有"存档"可保
  const id = holder(dataRoot, read.key);
  const hit = hot.get(id);
  if (hit) {
    hit.reads++;
    hit.lastReadAt = now;
    return hit;
  }
  if (hot.size >= WARM_MAX_ENTRIES) evictOldest();
  const entry: WarmEntry = { ...read, reads: 1, lastReadAt: now, nextAt: now + interval * 1000, ok: 0, fail: 0, lastMs: 0, lastError: "" };
  hot.set(id, entry);
  return entry;
}

function evictOldest(): void {
  let oldest: [string, WarmEntry] | null = null;
  for (const kv of hot) if (!oldest || kv[1].lastReadAt < oldest[1].lastReadAt) oldest = kv;
  if (oldest) hot.delete(oldest[0]);
}

/** 到点该预取的条目(没人读满 IDLE_MS 的不再预取,但留着 —— 再被读到就接着保热) */
export function dueEntries(dataRoot: string, baseSec: number, now = Date.now()): WarmEntry[] {
  const out: WarmEntry[] = [];
  for (const [id, e] of hot) {
    if (!id.startsWith(`${dataRoot}\u0000`)) continue;
    if (now - e.lastReadAt > WARM_IDLE_MS) continue;
    if (e.nextAt > now) continue;
    out.push(e);
  }
  return out.sort((a, b) => a.nextAt - b.nextAt);
}

/**
 * 供 `/warm` 看的现状(只读)。
 * 🔴 **不带 `symbol` 与 `args` 的值**:公开部署上访问者是匿名的,而"最近读过哪些主体"
 *    就是访问者的关注列表 —— 那是他的数据,不该出现在任何会被反代取到的响应里
 *    (所以这个路由只给不经反代的直连看,见 api.ts)。
 */
export function warmStatus(dataRoot: string, baseSec: number, now = Date.now()): Record<string, unknown> {
  const entries = [...hot.entries()]
    .filter(([id]) => id.startsWith(`${dataRoot}\u0000`))
    .map(([, e]) => ({
      endpoint: e.endpoint,
      cap_sec: e.capSec,
      interval_sec: warmIntervalSec(e.capSec, baseSec),
      age_sec: Math.round((now - e.lastReadAt) / 1000),
      reads: e.reads,
      warmed: e.ok,
      failed: e.fail,
      last_ms: e.lastMs,
      last_error: e.lastError || null,
      idles_out_in_sec: Math.max(0, Math.round((WARM_IDLE_MS - (now - e.lastReadAt)) / 1000)),
    }))
    .sort((a, b) => a.age_sec - b.age_sec);
  return { base_sec: baseSec, idle_sec: Math.round(WARM_IDLE_MS / 1000), entries };
}

export interface WarmerOpts {
  dataRoot: string;
  /** 基准节奏(秒):端点没声明时效上限时用它。必须 > 0 */
  baseSec: number;
  /** 真取一次。由 api.ts 注入 service.fetchEndpoint(避免 Core 模块之间互相 import) */
  fetch: (req: { endpoint: string; symbol?: string; args?: Record<string, unknown>; consistency: { mode: "fresh" }; warm: true }) => Promise<unknown>;
  /** 检查间隔(默认 20 秒)与单条之间的最小间隔(默认 WARM_GAP_MS) */
  tickMs?: number;
  gapMs?: number;
  /** 日志出口(默认 journald 里的 stderr);测试可换成收集数组 */
  log?: (line: string) => void;
  now?: () => number;
}

export interface Warmer {
  start(): void;
  stop(): void;
}

export function startWarmer(opts: WarmerOpts): Warmer {
  const baseSec = Math.max(1, Math.floor(opts.baseSec));
  const tickMs = opts.tickMs ?? 20_000;
  const gapMs = opts.gapMs ?? WARM_GAP_MS;
  const now = opts.now ?? (() => Date.now());
  const log = opts.log ?? ((line: string) => console.error(line));
  let timer: NodeJS.Timeout | null = null;
  let running = false;

  const tick = async (): Promise<void> => {
    if (running) return;                       // 上一轮还没跑完(有慢源):不叠第二轮
    running = true;
    try {
      for (const e of dueEntries(opts.dataRoot, baseSec, now())) {
        const interval = warmIntervalSec(e.capSec, baseSec)!;
        const snap = readSnapshot(opts.dataRoot, e.key);
        const ageMs = snap ? now() - Date.parse(snap.fetched_at) : Number.POSITIVE_INFINITY;
        if (ageMs < interval * 1000) {
          // 已经比节奏更新(访问者刚刷过):不重复取数,顺延到下一个整拍
          e.nextAt = now() + interval * 1000;
          continue;
        }
        const t0 = now();
        try {
          await opts.fetch({ endpoint: e.endpoint, ...(e.symbol ? { symbol: e.symbol } : {}), args: e.args, consistency: { mode: "fresh" }, warm: true });
          e.ok++;
          e.lastError = "";
          e.lastMs = now() - t0;
          log(`[warm] ${e.endpoint} 取到(${Math.round(e.lastMs / 100) / 10}s)`);
        } catch (err) {
          e.fail++;
          e.lastMs = now() - t0;
          e.lastError = msg(err).slice(0, 200);
          // 失败也要说,但别刷屏:连续失败只留最后一次的原因
          log(`[warm] ${e.endpoint} 没取到:${e.lastError}`);
        }
        e.nextAt = now() + interval * 1000;
        if (gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      }
    } finally {
      running = false;
    }
  };

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => void tick().catch((e) => log(`[warm] 这一轮出错:${msg(e)}`)), tickMs);
      timer.unref?.();                          // 别把进程按住不放(测试/命令行退出要能退)
      log(`[warm] 预取已启用:基准 ${baseSec}s,节奏 = 端点时效 × 0.8(45s-1800s),只保热真被读过的快照`);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
