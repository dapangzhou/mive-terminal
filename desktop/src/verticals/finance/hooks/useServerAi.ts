import { useEffect, useState } from "react";

import { backend, type ProductInfo } from "@/lib/backend";

export interface SelectableServerModel {
  id: string;
  label: string;
  tier?: "fast" | "deep";
}

export interface ServerAi {
  /** 服务端默认来源可用:页面不用先「接入 AI」 */
  available: boolean;
  /** 给人看的名字(模板 name,如「OpenCode Go(…)」) */
  label: string | null;
  loaded: boolean;
  defaultModel: string | null;
  selectableModels: SelectableServerModel[];
}

const NONE: ServerAi = { available: false, label: null, loaded: false, defaultModel: null, selectableModels: [] };

function serverAiFrom(info: ProductInfo): ServerAi {
  const p = info.provider;
  const hasProfile = p.profile !== null && info.config_error === null;
  const available = hasProfile && (p.kind === "local_agent" || (p.kind === "api" && p.key_present === true));
  const rawModels = Array.isArray(p.selectable_models) ? p.selectable_models : [];
  const selectableModels: SelectableServerModel[] = rawModels
    .filter((m): m is SelectableServerModel => !!m && typeof m.id === "string" && typeof m.label === "string")
    .map((m) => ({ id: m.id, label: m.label, ...(m.tier === "fast" || m.tier === "deep" ? { tier: m.tier } : {}) }));
  return {
    available,
    label: p.label ?? p.profile,
    loaded: true,
    defaultModel: typeof p.default_model === "string" ? p.default_model : null,
    selectableModels,
  };
}

let cache: ServerAi | null = null;
let inflight: Promise<ServerAi> | null = null;

function load(): Promise<ServerAi> {
  if (cache) return Promise.resolve(cache);
  inflight ??= backend.product()
    .then((info) => { cache = serverAiFrom(info); return cache; })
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
