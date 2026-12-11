/**
 * 访客 IP 归属地：本地 MMDB（DB-IP City Lite + ASN Lite），不把访客 IP 发给第三方 API。
 *
 * 🔴 为什么离线：公开站的管理员面板会展示完整 IP；把 IP 逐条发给在线归属地 API 等于把
 *    访问者信息交给第三方，还会受额度/网络影响。MMDB 文件放在本机，查询在进程内完成。
 * 🔴 只给管理员：归属地字段只随 `/admin/dashboard` 返回（该接口有管理员 cookie 闸门），
 *    公共页面与普通 API 不暴露 IP 或归属地。
 * 🔴 粗定位：城市级数据只适合判断"大致来自哪个国家/省/市"，VPN、代理、移动网络会失真；
 *    页面必须写清这一点，不能当成精确位置或用户画像。
 *
 * 数据来源：DB-IP Lite（https://db-ip.com），Creative Commons Attribution 4.0；
 * 页面上展示结果时必须保留 DB-IP 链接（见 Admin.tsx 页脚）。
 */
import fs from "node:fs";
import path from "node:path";

import maxmind, { type AsnResponse, type CityResponse, type Reader } from "maxmind";

export interface GeoInfo {
  country: string;
  country_code: string;
  region: string;
  city: string;
  asn: string;
  org: string;
  /** 内网 / 回环地址：不查库，明确标出来，避免显示成"未知国家" */
  private: boolean;
}

export interface GeoStatus {
  available: boolean;
  city_db: string;
  asn_db: string;
  city_build_at: string;
  asn_build_at: string;
  error: string;
}

export interface GeoLookup {
  lookup(ip: string): GeoInfo | null;
  status: GeoStatus;
}

const CITY_DB = "dbip-city-lite.mmdb";
const ASN_DB = "dbip-asn-lite.mmdb";
const CACHE = new Map<string, Promise<GeoLookup>>();

function nameOf(names: object | undefined, fallback = ""): string {
  if (!names) return fallback;
  const map = names as Record<string, string | undefined>;
  return map["zh-CN"] || map.zh || map.en || fallback;
}

function isPrivateIp(ip: string): boolean {
  if (!ip || ip === "-") return false;
  if (ip.includes(":")) {
    const v = ip.toLowerCase();
    return v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9")
      || v.startsWith("fea") || v.startsWith("feb");
  }
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a = 0, b = 0] = parts;
  return a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function decodePath(dataRoot: string): { city: string; asn: string } {
  const envCity = (process.env.VRA_GEOIP_CITY_DB ?? "").trim();
  const envAsn = (process.env.VRA_GEOIP_ASN_DB ?? "").trim();
  const dir = path.join(dataRoot, "geo");
  return {
    city: envCity ? path.resolve(envCity) : path.join(dir, CITY_DB),
    asn: envAsn ? path.resolve(envAsn) : path.join(dir, ASN_DB),
  };
}

function readable(file: string): boolean {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/** 打开一套归属地库；同一 dataRoot 只开一次（maxmind Reader 常驻内存映射）。 */
export function openGeo(dataRoot: string): Promise<GeoLookup> {
  const key = path.resolve(dataRoot);
  const existing = CACHE.get(key);
  if (existing) return existing;
  const pending = buildGeo(key);
  CACHE.set(key, pending);
  // 失败 / 库缺失不缓存：补上数据库文件后无需重启就能重试；可用后常驻。
  void pending.then((geo) => {
    if (!geo.status.available && CACHE.get(key) === pending) CACHE.delete(key);
  }).catch(() => { if (CACHE.get(key) === pending) CACHE.delete(key); });
  return pending;
}

async function buildGeo(dataRoot: string): Promise<GeoLookup> {
  const paths = decodePath(dataRoot);
  const cityOk = readable(paths.city);
  const asnOk = readable(paths.asn);
  const status: GeoStatus = {
    available: false,
    city_db: path.basename(paths.city),
    asn_db: path.basename(paths.asn),
    city_build_at: "",
    asn_build_at: "",
    error: "",
  };

  if (!cityOk) {
    status.error = `未安装城市归属地库 ${CITY_DB}（放到 ${path.basename(path.dirname(paths.city))}/ 目录后刷新即可）`;
    return { lookup: () => null, status };
  }

  let city: Reader<CityResponse> | null = null;
  let asn: Reader<AsnResponse> | null = null;
  try {
    city = await maxmind.open<CityResponse>(paths.city, { cache: { max: 10_000 }, watchForUpdates: true });
    status.city_build_at = city.metadata.buildEpoch.toISOString();
  } catch (e) {
    status.error = `城市归属地库无法读取：${e instanceof Error ? e.message : String(e)}`;
    return { lookup: () => null, status };
  }
  if (asnOk) {
    try {
      asn = await maxmind.open<AsnResponse>(paths.asn, { cache: { max: 10_000 }, watchForUpdates: true });
      status.asn_build_at = asn.metadata.buildEpoch.toISOString();
    } catch {
      // ASN 是增强项：坏了不影响城市/国家，只在状态里说明。
      status.error = "ASN 归属地库无法读取；网络信息暂不可用";
    }
  }
  status.available = true;

  const lookup = (ip: string): GeoInfo | null => {
    if (!ip || ip === "-") return null;
    if (isPrivateIp(ip)) {
      return { country: "内网", country_code: "", region: "", city: "", asn: "", org: "", private: true };
    }
    let cityRow: CityResponse | null = null;
    try { cityRow = city?.get(ip) ?? null; } catch { cityRow = null; }
    let asnRow: AsnResponse | null = null;
    try { asnRow = asn?.get(ip) ?? null; } catch { asnRow = null; }
    const asnCountry = (asnRow as unknown as { country?: { iso_code?: string; names?: object } } | null)?.country;
    if (!cityRow && !asnRow) return null;
    const countryCode = cityRow?.country?.iso_code || asnCountry?.iso_code || "";
    const country = nameOf(cityRow?.country?.names, countryCode);
    const region = nameOf(cityRow?.subdivisions?.[0]?.names);
    const cityName = nameOf(cityRow?.city?.names);
    const number = asnRow?.autonomous_system_number;
    return {
      country: country || "未知",
      country_code: countryCode,
      region,
      city: cityName,
      asn: number ? `AS${number}` : "",
      org: asnRow?.autonomous_system_organization ?? "",
      private: false,
    };
  };
  return { lookup, status };
}

/** 归属地一行展示：市 · 省 · 国家；没有时给「未知」。 */
export function geoText(geo: GeoInfo | null | undefined): string {
  if (!geo) return "未知";
  if (geo.private) return "内网";
  return [geo.city, geo.region, geo.country].filter(Boolean).join(" · ") || "未知";
}
