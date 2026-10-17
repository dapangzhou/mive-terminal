import { useEffect, useState } from "react";

import { backend, type ProductInfo } from "@/lib/backend";

/**
 * 服务端的**后台默认 AI 来源**是否就绪。
 *
 * 公开部署(部署者在服务器上配好 provider.profile 与密钥变量)时,访问者本浏览器没有任何配置
 * 也应该能直接用 AI;这里读的就是同一份脱敏投影:`/product` 里 provider.profile 存在、
 * 模板没报 config_error、API 来源的密钥变量已设置。
 *
 * 🔴 只拿到环境变量**名**与一个布尔值,密钥本体永远不进浏览器(与 Settings 页同一口径)。
 */
export interface ServerAi {
  /** 服务端默认来源可用:页面不用先「接入 AI」 */
  available: boolean;
  /** 给人看的名字(模板 name,如「OpenCode Go(…)」) */
  label: string | null;
  loaded: boolean;
}

const NONE: ServerAi = { available: false, label: null, loaded: false };

function serverAiFrom(info: ProductInfo): ServerAi {
  const p = info.provider;
  const hasProfile = p.profile !== null && info.config_error === null;
  const available = hasProfile && (p.kind === "local_agent" || (p.kind === "api" && p.key_present === true));
  return { available, label: p.label ?? p.profile, loaded: true };
}

// 模块级缓存:Layout / 首页 / 控制台可能同时挂载,只请求一次
let cache: ServerAi | null = null;
let inflight: Promise<ServerAi> | null = null;

function load(): Promise<ServerAi> {
  if (cache) return Promise.resolve(cache);
  inflight ??= backend.product()
    .then((info) => { cache = serverAiFrom(info); return cache; })
    // 读不到就按「没有服务端默认」处理,让页面回到原有的「接入 AI」引导;
    // 真的不可用时,发消息的错误由后端如实报出,不在这里编一个原因
    .catch(() => NONE)
    .finally(() => { inflight = null; });
  return inflight;
}

export function useServerAi(): ServerAi {
  const [state, setState] = useState<ServerAi>(cache ?? NONE);
  useEffect(() => {
    let alive = true;
    void load().then((s) => { if (alive) setState(s); });
    return () => { alive = false; };
  }, []);
  return state;
}
