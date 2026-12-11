/**
 * 版本与更新状态模块（独立部署模式）：
 * 已断开外部更新源，不在服务端向外发起任何版本探测请求。
 */
import path from "node:path";
import { readJsonIfExists } from "./fsutil.ts";
import { ServiceError } from "./service.ts";
import { productVersion } from "./version.ts";

export const RELEASES_API = "";
export const RELEASES_LIST_API = "";
export const RELEASE_PAGE = "";
export const CHECK_INTERVAL_MS = 24 * 3600 * 1000;
export const RETRY_INTERVAL_MS = 3600 * 1000;
export const FETCH_TIMEOUT_MS = 5000;

export interface LatestRelease { version: string; tag: string; url: string; published_at: string | null }
export interface UpdateState {
  enabled: boolean;
  skip_version: string | null;
  checked_at: string | null;
  latest: LatestRelease | null;
  error: string | null;
}
export interface UpdateView extends UpdateState {
  current: string;
  /** portable = 免安装包(包根有 package-info.json 且 kind=portable);其余按源码安装 */
  install: "portable" | "source";
  env_disabled: boolean;
  update_available: boolean;
}
export interface UpdateDeps {
  repoRoot: string;
  dataRoot: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
  current?: string;
}

/** "v2.1.0" / "2.1.0" → [2,1,0];带预发布后缀或看不懂的一律 null(不提示) */
export function parseVersion(v: unknown): [number, number, number] | null {
  if (typeof v !== "string") return null;
  const m = v.trim().match(/^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(a: string, b: string): boolean {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

export function envDisabled(_env: NodeJS.ProcessEnv): boolean {
  return true;
}

export function installKind(repoRoot: string): "portable" | "source" {
  const info = readJsonIfExists<{ kind?: unknown }>(path.join(repoRoot, "package-info.json"));
  return info?.kind === "portable" ? "portable" : "source";
}

export const releaseUrl = (_tag: string): string => "";

function selfHostedView(d: UpdateDeps): UpdateView {
  return {
    enabled: false,
    skip_version: null,
    checked_at: null,
    latest: null,
    error: null,
    current: d.current ?? productVersion(),
    install: installKind(d.repoRoot),
    env_disabled: true,
    update_available: false,
  };
}

/** GET /update：独立部署版本固定返回禁用状态，不发起任何外部请求 */
export async function updateStatus(d: UpdateDeps, _opts: { force?: boolean } = {}): Promise<UpdateView> {
  return selfHostedView(d);
}

/** POST /update：保留参数校验语义，但不写外部发布地址或联网检查 */
export async function updateAction(d: UpdateDeps, body: Record<string, unknown>): Promise<UpdateView> {
  const action = body.action;
  if (action === "check") return selfHostedView(d);
  if (action === "disable" || action === "enable") return selfHostedView(d);
  if (action === "skip") {
    if (!parseVersion(body.version)) throw new ServiceError("bad_update_action", "要跳过的版本号看不懂,例如 2.1.0");
    return selfHostedView(d);
  }
  throw new ServiceError("bad_update_action", "action 只能是 disable / enable / skip / check");
}
