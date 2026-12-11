/**
 * 一份对话的状态机 —— **两个外壳共用**：右上角那个按页问的抽屉，和从底部推上来的控制台。
 *
 * 抽出来是因为这套逻辑里有一半是"看不出来但会出错"的东西（半截回答、换 key 竞态、
 * 后端 session 归属），复制两份迟早会有一份先坏，而且坏了没人看得出来。
 *
 * 🔴 **对话按 key 分开存**：不同页面 / 不同用途的上下文不同，混在一起比不存更让人困惑。
 * 🔴 **没答完的那一轮不落盘、也不进下一轮**：半截回答会被模型当成自己上一轮的完整发言，
 *    而孤零零的提问会被当成还在等回答 —— 它会去答一道被放弃的题。
 * 🔴 **在途的一轮只被用户显式中止**（「停止」/ 清空 / 删掉这条，2026-10-24）：导航换页、
 *    收起面板、组件卸载只**脱离视图** —— 请求在模块级的 liveTurns 里继续跑完，结果落回
 *    **发起时的那个键与线程代数**，切回来时对话还在。原先"换 key 即中止"防的是迟到的回答
 *    写错地方；现在落盘键跟着**轮次**走而不是跟着视图走，同一条边界由 liveTurns 保证。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { smoothStepChars } from "./streamMarkdown.ts";

const CHAT_KEY = "vr-ai-chat:";
const EPOCH_KEY = "vr-ai-epoch:";
/** localStorage 总配额约 5MB，而一轮长回答可能上万字；不设上限迟早写爆，而且是静默失败 */
const MAX_PERSISTED = 80;
const MAX_THINKING_PERSIST = 4_000;

export interface AiToolStep {
  id: string;
  name: string;
  label: string;
  state: "running" | "done" | "error";
  target?: string;
  durationMs?: number;
}

export interface AiMsg {
  role: "user" | "assistant";
  content: string;
  /** 没收完就被中止的回答。**界面照常显示**（用户看得到已经拿到的部分），但不落盘、不进下一轮 */
  partial?: boolean;
  /** 流式进行中的过程状态(2026-11-14):"深度思考中…"/"正在调用 联网搜索…"。只在 partial 气泡上显示,落盘前清掉 */
  status?: string;
  /** 推理模型思考过程正文（可折叠展示与落盘回看） */
  thinking?: string;
  /** 本轮调用工具的有序时间线 */
  steps?: AiToolStep[];
  /** 输出到达单次上限被截断，保留已生成内容供「继续生成」 */
  truncated?: boolean;
  /** 仅当前会话内存持有的待确认元数据（如工具确认任务），刷新不持久化 */
  pendingMeta?: unknown;
}

export type AiSendResult =
  | string
  | {
    reply: string;
    truncated?: boolean;
    pendingMeta?: unknown;
  };

/**
 * 发一轮。`onDelta` / `onStatus` / `onThinking` / `onToolStep` 是流式增量回调:
 * 实现方(backend.chatStream)逐段给正文、思考内容与工具进度,hook 把它们实时写进最后那个 partial 气泡;
 * 附带 `history` 以便后端线程因重启或超期丢失时无感重建上下文。
 */
export type AiSend = (args: {
  message: string;
  session: string;
  signal: AbortSignal;
  history?: { role: "user" | "assistant"; content: string }[];
  onDelta?: (chunk: string) => void;
  onStatus?: (status: string) => void;
  onThinking?: (chunk: string) => void;
  onToolStep?: (step: { name: string; label?: string; state: "start" | "done"; target?: string; ok?: boolean; durationMs?: number }) => void;
}) => Promise<AiSendResult>;

const readText = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null; // 隐私模式 / 配额满时会**抛异常**，不是返回 null
  }
};
const writeText = (k: string, v: string): boolean => {
  try {
    localStorage.setItem(k, v);
    return true;
  } catch {
    return false;
  }
};
const dropText = (k: string): boolean => {
  try {
    localStorage.removeItem(k);
    return true;
  } catch {
    return false;
  }
};

function sanitizeSteps(raw: unknown): AiToolStep[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: AiToolStep[] = [];
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<AiToolStep>;
    if (typeof obj.name !== "string" || typeof obj.label !== "string") continue;
    const state = obj.state === "running" || obj.state === "done" || obj.state === "error" ? obj.state : "done";
    out.push({
      id: typeof obj.id === "string" && obj.id ? obj.id : `${obj.name}-${out.length}`,
      name: obj.name,
      label: obj.label,
      state,
      ...(typeof obj.target === "string" && obj.target ? { target: obj.target } : {}),
      ...(typeof obj.durationMs === "number" && Number.isFinite(obj.durationMs) ? { durationMs: obj.durationMs } : {}),
    });
  }
  return out.length ? out : undefined;
}

export function parseChat(raw: string | null): AiMsg[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return []; // 旧版本 / 被手工改坏：当没有，别让页面崩
    const out: AiMsg[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const m = item as AiMsg;
      if (typeof m.content !== "string" || (m.role !== "user" && m.role !== "assistant")) continue;
      const steps = sanitizeSteps(m.steps);
      out.push({
        role: m.role,
        content: m.content,
        ...(typeof m.thinking === "string" && m.thinking ? { thinking: m.thinking } : {}),
        ...(steps ? { steps } : {}),
        ...(m.truncated === true ? { truncated: true } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function loadChat(key: string): AiMsg[] {
  return parseChat(readText(CHAT_KEY + key));
}

/**
 * 只保留**完整的轮次**。partial 的回答要连同它前面那条提问一起丢 ——
 * 只丢回答会留下一个孤立的提问，模型在 history 里看到连续两条用户发言，
 * 会把那个被放弃的问题当成还在等答案。
 */
export function completeTurns(msgs: AiMsg[]): AiMsg[] {
  const out: AiMsg[] = [];
  for (const m of msgs) {
    if (m.partial) {
      if (out.length && out[out.length - 1]?.role === "user") out.pop();
      continue;
    }
    out.push(m);
  }
  return out;
}

/** 提炼发往后端重建会话的精简历史：去掉未完成、截断回答以及系统/确认临时数据。 */
export function compactClientHistory(msgs: AiMsg[]): { role: "user" | "assistant"; content: string }[] {
  const completed = completeTurns(msgs);
  const clean: { role: "user" | "assistant"; content: string }[] = [];
  for (let i = 0; i < completed.length; i += 1) {
    const m = completed[i]!;
    if (m.truncated) {
      if (clean.length && clean[clean.length - 1]?.role === "user") clean.pop();
      continue;
    }
    const text = m.content.trim().slice(0, 3_000);
    if (!text) continue;
    clean.push({ role: m.role, content: text });
  }
  const tail = clean.slice(-12);
  while (tail.length && tail[0]?.role !== "user") tail.shift();
  const out: { role: "user" | "assistant"; content: string }[] = [];
  let chars = 0;
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const item = tail[i]!;
    if (chars + item.content.length > 12_000 && out.length >= 2) break;
    out.unshift(item);
    chars += item.content.length;
  }
  while (out.length && out[0]?.role !== "user") out.shift();
  return out;
}

/**
 * 删掉一份对话的全部痕迹。
 * 🔴 由这里导出、而不是让调用方自己拼 `"vr-ai-chat:" + id` —— 键的前缀只有一处定义，
 *    否则删的时候少删一个（比如 epoch），下次新建同名对话会**继承上一条的后端线程**。
 */
export const AI_CHAT_HYDRATED = "vr:ai-chat-hydrated";

export function hydrateChatStorage(key: string, msgs: AiMsg[]): void {
  saveChat(key, msgs);
  if (typeof globalThis.dispatchEvent === "function" && typeof CustomEvent === "function") {
    globalThis.dispatchEvent(new CustomEvent(AI_CHAT_HYDRATED, { detail: { key } }));
  }
}

export function dropChat(key: string): void {
  dropText(CHAT_KEY + key);
  dropText(EPOCH_KEY + key);
}

function stripForStorage(m: AiMsg): AiMsg {
  const clean: AiMsg = { role: m.role, content: m.content };
  if (m.thinking) clean.thinking = m.thinking.slice(0, MAX_THINKING_PERSIST);
  if (m.steps?.length) {
    clean.steps = m.steps.map((s) => ({ ...s, state: s.state === "running" ? "done" : s.state }));
  }
  if (m.truncated) clean.truncated = true;
  return clean;
}

export function saveChat(key: string, msgs: AiMsg[]): boolean {
  const keep = completeTurns(msgs);
  if (!keep.length) {
    return dropText(CHAT_KEY + key);
  }
  return writeText(CHAT_KEY + key, JSON.stringify(keep.slice(-MAX_PERSISTED).map(stripForStorage)));
}

const sameMsg = (a: AiMsg, b: AiMsg) => a.role === b.role && a.content === b.content;

/**
 * 两个标签页开着同一份对话时，各自整份写回会互相覆盖：A 存了一轮，B 拿着旧列表再存一轮，A 那轮就没了
 * （Codex 审计 2026-10-09 D1）。⇒ 存储里的那份为底，接上本页在 base（上次和存储对齐时本页的完整轮次）之后新增的消息。
 * 本页不是在 base 上往后加（清空了、内容换了）⇒ 返回 null，以本页为准。
 */
export function mergeChat(disk: AiMsg[], base: AiMsg[], mine: AiMsg[]): AiMsg[] | null {
  // mine 里哪些位置是完整轮次（与 completeTurns 同一规则），好找到 base 最后一条在 mine 里的位置
  const kept: number[] = [];
  mine.forEach((m, i) => {
    if (m.partial) { if (kept.length && mine[kept[kept.length - 1]!]?.role === "user") kept.pop(); return; }
    kept.push(i);
  });
  if (kept.length < base.length || !base.every((m, i) => sameMsg(m, mine[kept[i]!]!))) return null;
  const cut = base.length ? kept[base.length - 1]! + 1 : 0;
  return [...disk, ...mine.slice(cut)];
}

/** 本页上次和存储对齐的那一刻：存储里的原文，以及本页当时的完整轮次 */
export interface ChatSync { key: string; text: string | null; turns: AiMsg[] }

export function chatSyncOf(key: string, msgs: AiMsg[]): ChatSync {
  return { key, text: readText(CHAT_KEY + key), turns: completeTurns(msgs) };
}

/** 落盘：存储自上次对齐后被别的标签页改过就先合并。返回该显示的消息、存没存上、新的对齐点 */
export function persistChat(key: string, sync: ChatSync, msgs: AiMsg[]): { msgs: AiMsg[]; saved: boolean; sync: ChatSync } {
  const disk = readText(CHAT_KEY + key);
  const out = sync.key === key && disk !== sync.text ? mergeChat(parseChat(disk), sync.turns, msgs) ?? msgs : msgs;
  const saved = saveChat(key, out);
  return saved ? { msgs: out, saved, sync: chatSyncOf(key, out) } : { msgs, saved, sync };
}

/**
 * 清空一份对话的存储，并把后端线程编号换成 next。编号存下了才返回 true。
 * 🔴 编号没存下就不能算清空：刷新后读回旧编号，下一次提问又接回清空前那条后端线程，
 *    模型把清掉的内容带回上下文（Codex 审计第三轮 D5）。
 *    存储满了时，先删掉这份对话腾出地方再写一次；还写不进去就把对话原样放回去。
 */
export function clearChatStorage(key: string, next: number): boolean {
  const epochKey = EPOCH_KEY + key, chatKey = CHAT_KEY + key;
  if (!writeText(epochKey, String(next))) {
    const before = readText(chatKey);
    dropText(chatKey);
    if (!writeText(epochKey, String(next))) {
      if (before !== null) writeText(chatKey, before);
      return false;
    }
  }
  dropText(chatKey);
  return true;
}

/**
 * 清空用的新线程编号：取本页记着的和存储里的较大那个再加一。
 * 🔴 只按本页的加一：两个标签页开着同一份对话，A 清空（编号 1）又聊了一轮，B 再清空还是从 0 加到 1，
 *    B 的下一问接上 A 刚聊过的那条后端线程（第四轮审计 D3）。
 */
export function nextEpoch(key: string, current: number): number {
  return Math.max(current, Number(readText(EPOCH_KEY + key) ?? 0) || 0) + 1;
}

/**
 * 对话 key → 后端 session id。后端只收 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`，
 * 而 key 里有 `/`、中文、各种代码。
 * 🔴 **带哈希**，不是单纯替换非法字符：`/a/b` 与 `/a-b` 替换后会撞成同一个 session，
 *    那就是两份对话共用后端一条线程 —— 而界面上看不出来。
 * `epoch` 让「清空对话」在后端也真的换一条线程（否则清了界面，模型还记着）。
 */
export function sessionId(key: string, epoch: number): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const slug = key.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 40);
  return `p${h.toString(36)}-${slug || "x"}-${epoch}`.slice(0, 64);
}

interface StreamPatch {
  text: string;
  status: string;
  thinking: string;
  steps: AiToolStep[];
}

function advanceSliceLen(raw: string, shownLen: number, step: number): number {
  let next = Math.min(raw.length, shownLen + Math.max(0, step));
  if (next > 0 && next < raw.length) {
    const code = raw.charCodeAt(next - 1);
    if (code >= 0xd800 && code <= 0xdbff) next += 1;
  }
  return Math.min(raw.length, next);
}

interface LiveTurn {
  question: string;
  epoch: number;
  ac: AbortController;
  attached: boolean;
  onSettle: ((payload: { reply: string; thinking: string; steps: AiToolStep[]; truncated?: boolean; pendingMeta?: unknown } | null, err: string | null) => void) | null;
  rawText: string;
  text: string;
  status: string;
  rawThinking: string;
  thinking: string;
  steps: AiToolStep[];
  onStreamPatch: ((patch: StreamPatch) => void) | null;
}

const liveTurns = new Map<string, LiveTurn>();

/** 显式中止某个键上的在途轮次（「删掉这条记录」用：删了就该停，而不是让结果复活）。 */
export function abortLiveTurn(key: string): void {
  const t = liveTurns.get(key);
  if (!t) return;
  liveTurns.delete(key);
  t.ac.abort();
}

function detachSettle(key: string, turn: LiveTurn, reply: string, truncated?: boolean): void {
  try {
    if ((Number(readText(EPOCH_KEY + key) ?? 0) || 0) !== turn.epoch) return;
    const disk = parseChat(readText(CHAT_KEY + key));
    const finishedSteps = turn.steps.map((s) => ({ ...s, state: s.state === "running" ? "done" as const : s.state }));
    const fullThinking = turn.rawThinking || turn.thinking;
    saveChat(key, [
      ...disk,
      { role: "user", content: turn.question },
      {
        role: "assistant",
        content: reply,
        ...(fullThinking ? { thinking: fullThinking } : {}),
        ...(finishedSteps.length ? { steps: finishedSteps } : {}),
        ...(truncated ? { truncated: true } : {}),
      },
    ]);
  } catch {
    /* 存储坏了就不落盘：视图回来时至少还有界面这一份（若它还挂着） */
  }
}

export interface AiChat {
  msgs: AiMsg[];
  key: string;
  loading: boolean;
  err: string | null;
  info: string | null;
  submit: (text: string, decorate?: (q: string) => string) => Promise<void>;
  clear: () => void;
  abort: () => void;
  regenerate: (decorate?: (q: string) => string) => Promise<void>;
  editAndResend: (msgIndex: number, newText: string, decorate?: (q: string) => string) => Promise<void>;
  continueLast: (decorate?: (q: string) => string) => Promise<void>;
  retryLast: (() => Promise<void>) | null;
  patchPendingMeta: (msgIndex: number, updater: (prev: unknown) => unknown) => void;
}

export function useAiChat(key: string, send: AiSend): AiChat {
  const [epoch, setEpoch] = useState(0);
  const epochRef = useRef(epoch);
  epochRef.current = epoch;
  const [chat, setChat] = useState<{ key: string; msgs: AiMsg[] }>(() => ({ key, msgs: key ? loadChat(key) : [] }));
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [failedAttempt, setFailedAttempt] = useState<{ text: string; decorate?: (q: string) => string; key: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const submittingRef = useRef<AbortController | null>(null);
  const keyRef = useRef(key);
  keyRef.current = key;
  const sendRef = useRef(send);
  sendRef.current = send;
  const synced = useRef<ChatSync>({ key: "", text: null, turns: [] });
  const attachedKeyRef = useRef("");

  const setMsgs = useCallback(
    (updater: AiMsg[] | ((prev: AiMsg[]) => AiMsg[])) =>
      setChat((c) => {
        const next = { key: c.key, msgs: typeof updater === "function" ? updater(c.msgs) : updater };
        chatRef.current = next;
        return next;
      }),
    [],
  );

  const detach = useCallback(() => {
    const t = liveTurns.get(attachedKeyRef.current);
    if (t) { t.attached = false; t.onSettle = null; t.onStreamPatch = null; }
    attachedKeyRef.current = "";
  }, []);

  useEffect(() => {
    const onHydrated = (ev: Event) => {
      const targetKey = (ev as CustomEvent<{ key?: string }>).detail?.key;
      if (!targetKey || targetKey !== key || liveTurns.has(key)) return;
      const reloaded = loadChat(key);
      synced.current = chatSyncOf(key, reloaded);
      const nextState = { key, msgs: reloaded };
      chatRef.current = nextState;
      setChat(nextState);
    };
    globalThis.addEventListener?.(AI_CHAT_HYDRATED, onHydrated);
    return () => {
      globalThis.removeEventListener?.(AI_CHAT_HYDRATED, onHydrated);
    };
  }, [key]);

  useEffect(() => {
    detach();
    abortRef.current = null;
    submittingRef.current = null;
    setLoading(false);
    setErr(null);
    setInfo(null);
    setFailedAttempt(null);
    const storedEpoch = Number(readText(EPOCH_KEY + key) ?? 0) || 0;
    setEpoch(storedEpoch);
    const loaded = key ? loadChat(key) : [];
    synced.current = chatSyncOf(key, loaded);
    const initial = { key, msgs: loaded };
    chatRef.current = initial;
    setChat(initial);
    const live = key ? liveTurns.get(key) : undefined;
    if (live && live.epoch === storedEpoch) {
      live.attached = true;
      live.text = live.rawText;
      live.thinking = live.rawThinking;
      attachedKeyRef.current = key;
      abortRef.current = live.ac;
      submittingRef.current = live.ac;
      setLoading(true);
      const takenOver = {
        key,
        msgs: [
          ...loaded,
          { role: "user" as const, content: live.question },
          {
            role: "assistant" as const,
            content: live.text,
            partial: true,
            ...(live.status ? { status: live.status } : {}),
            ...(live.thinking ? { thinking: live.thinking } : {}),
            ...(live.steps.length ? { steps: live.steps } : {}),
          },
        ],
      };
      chatRef.current = takenOver;
      setChat(takenOver);
      live.onStreamPatch = (patch) => {
        setMsgs((m) =>
          m.map((msg, i) =>
            i === m.length - 1 && msg.role === "assistant"
              ? {
                ...msg,
                content: patch.text,
                ...(patch.status ? { status: patch.status } : { status: undefined }),
                ...(patch.thinking ? { thinking: patch.thinking } : {}),
                ...(patch.steps.length ? { steps: patch.steps } : {}),
              }
              : msg,
          ),
        );
      };
      live.onSettle = (payload, settleErr) => {
        if (payload && payload.reply.trim()) {
          setMsgs((m) =>
            m.map((msg, i) =>
              i === m.length - 1 && msg.role === "assistant"
                ? {
                  role: "assistant",
                  content: payload.reply,
                  ...(payload.thinking ? { thinking: payload.thinking } : {}),
                  ...(payload.steps.length ? { steps: payload.steps } : {}),
                  ...(payload.truncated ? { truncated: true } : {}),
                  ...(payload.pendingMeta !== undefined ? { pendingMeta: payload.pendingMeta } : {}),
                }
                : msg,
            ),
          );
        } else {
          setMsgs((m) => {
            const last = m[m.length - 1];
            if (!last || last.role !== "assistant") return m;
            if (last.content) return m.map((msg, i) => (i === m.length - 1 ? { ...msg, status: undefined } : msg));
            return m.slice(0, m[m.length - 2]?.role === "user" ? -2 : -1);
          });
          if (settleErr) setErr(settleErr);
        }
      };
    }
  }, [key, detach, setMsgs]);

  useEffect(() => {
    if (!key || chat.key !== key) return;
    const r = persistChat(key, synced.current, chat.msgs);
    synced.current = r.sync;
    if (r.msgs !== chat.msgs) {
      const next = { key, msgs: r.msgs };
      chatRef.current = next;
      setChat(next);
    }
    setStorageWarning(!r.saved
      ? "浏览器存储空间不足或不可用，本次聊天未能保存。请先复制重要内容，再刷新或关闭页面。"
      : completeTurns(r.msgs).length > MAX_PERSISTED
        ? "此对话仅在浏览器保留最近 20 轮。重要结论请及时存入沉淀或复制备份。"
        : null);
  }, [key, chat]);

  useEffect(() => () => detach(), [detach]);

  const abort = useCallback(() => {
    const turnKey = attachedKeyRef.current || keyRef.current;
    const turn = liveTurns.get(turnKey);
    if (turn) {
      liveTurns.delete(turnKey);
      turn.ac.abort();
    }
    const hadRequest = !!abortRef.current;
    abortRef.current?.abort();
    abortRef.current = null;
    submittingRef.current = null;
    setLoading(false);
    if (hadRequest) {
      setMsgs((m) => completeTurns(m));
      setErr(null);
      setInfo("已停止等待，并已请求中止本轮。已启动的后台任务需在对应页面单独取消。");
    }
  }, [setMsgs]);

  const clear = useCallback(() => {
    // 后端也换一条线程：只清界面的话，模型还记着刚才聊过什么。新编号**先存下**再清，存不下就不清、说清楚
    const next = nextEpoch(keyRef.current, epochRef.current);
    if (!clearChatStorage(keyRef.current, next)) {
      setErr("浏览器存储写不进去，这次没有清空：清了的话，刷新页面后模型还会接着用刚才的对话。请先释放浏览器存储（比如删掉别的对话）再试。");
      return;
    }
    abort();
    setErr(null);
    setInfo(null);
    setFailedAttempt(null);
    setMsgs([]);
    setEpoch(next);
  }, [abort, setMsgs]);

  const session = useMemo(() => sessionId(key, epoch), [key, epoch]);
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const dispatchTurn = useCallback(
    async (q: string, decorate?: (raw: string) => string, baseMsgsOverride?: AiMsg[], explicitSession?: string) => {
      if (!q || submittingRef.current) return;
      const startedKey = keyRef.current;
      const stale = liveTurns.get(startedKey);
      if (stale) {
        liveTurns.delete(startedKey);
        stale.ac.abort();
      }
      const baseMsgs = baseMsgsOverride ?? (chatRef.current.key === startedKey ? chatRef.current.msgs : []);
      const historyForBackend = compactClientHistory(baseMsgs);
      const ac = new AbortController();
      submittingRef.current = ac;
      const turn: LiveTurn = {
        question: q,
        epoch: epochRef.current,
        ac,
        attached: true,
        onSettle: null,
        rawText: "",
        text: "",
        status: "正在连接模型…",
        rawThinking: "",
        thinking: "",
        steps: [],
        onStreamPatch: null,
      };
      liveTurns.set(startedKey, turn);
      attachedKeyRef.current = startedKey;
      setErr(null);
      setInfo(null);
      setFailedAttempt(null);
      setMsgs([...baseMsgs, { role: "user", content: q }, { role: "assistant", content: "", partial: true, status: "正在连接模型…" }]);
      setLoading(true);
      void import("./MarkdownView").then((m) => m.preloadMarkdown()).catch(() => {});

      const patchLast = (fn: (m: AiMsg) => AiMsg) =>
        setMsgs((m) => m.map((msg, i) => (i === m.length - 1 && msg.role === "assistant" ? fn(msg) : msg)));

      abortRef.current?.abort();
      abortRef.current = ac;
      const alive = () => abortRef.current === ac && !ac.signal.aborted;

      const hasRaf = typeof requestAnimationFrame === "function";
      const reducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const rafFn = hasRaf ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 0);
      const cancelRafFn = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : (id: number) => clearTimeout(id);
      let streamRaf = 0;
      const pushStream = () => {
        if (liveTurns.get(startedKey) !== turn) return;
        const stepsSnapshot = turn.steps.map((s) => ({ ...s }));
        if (turn.onStreamPatch) {
          turn.onStreamPatch({ text: turn.text, status: turn.status, thinking: turn.thinking, steps: stepsSnapshot });
          return;
        }
        if (turn.attached && alive()) {
          patchLast((m) => ({
            ...m,
            content: turn.text,
            ...(turn.status ? { status: turn.status } : { status: undefined }),
            ...(turn.thinking ? { thinking: turn.thinking } : {}),
            ...(stepsSnapshot.length ? { steps: stepsSnapshot } : {}),
          }));
        }
      };
      const scheduleStream = () => {
        if (streamRaf) return;
        streamRaf = rafFn(() => {
          streamRaf = 0;
          if (liveTurns.get(startedKey) !== turn) return;
          if (!hasRaf || reducedMotion) {
            turn.text = turn.rawText;
            turn.thinking = turn.rawThinking;
          } else {
            const textPending = turn.rawText.length - turn.text.length;
            if (textPending > 0) {
              const nextLen = advanceSliceLen(turn.rawText, turn.text.length, smoothStepChars(textPending));
              turn.text = turn.rawText.slice(0, nextLen);
            }
            const thinkPending = turn.rawThinking.length - turn.thinking.length;
            if (thinkPending > 0) {
              const nextThinkLen = advanceSliceLen(
                turn.rawThinking,
                turn.thinking.length,
                Math.max(6, Math.ceil(thinkPending / 3)),
              );
              turn.thinking = turn.rawThinking.slice(0, nextThinkLen);
            }
          }
          pushStream();
          if (
            hasRaf &&
            !reducedMotion &&
            liveTurns.get(startedKey) === turn &&
            (turn.text.length < turn.rawText.length || turn.thinking.length < turn.rawThinking.length)
          ) {
            scheduleStream();
          }
        }) as unknown as number;
      };

      try {
        const rawOut = await sendRef.current({
          message: decorate ? decorate(q) : q,
          session: explicitSession ?? sessionRef.current,
          signal: ac.signal,
          history: historyForBackend,
          onDelta: (chunk) => {
            turn.rawText += chunk;
            turn.status = "";
            scheduleStream();
          },
          onStatus: (status) => {
            turn.status = status;
            scheduleStream();
          },
          onThinking: (chunk) => {
            turn.rawThinking += chunk;
            if (!turn.rawText && (!turn.status || turn.status === "正在连接模型…")) {
              turn.status = "深度思考中…";
            }
            scheduleStream();
          },
          onToolStep: (step) => {
            if (step.state === "start") {
              turn.steps.push({
                id: `${step.name}-${turn.steps.length}`,
                name: step.name,
                label: step.label ?? step.name,
                state: "running",
                ...(step.target ? { target: step.target } : {}),
              });
            } else {
              const idx = [...turn.steps].reverse().findIndex((s) => s.name === step.name && s.state === "running");
              const realIdx = idx >= 0 ? turn.steps.length - 1 - idx : -1;
              if (realIdx >= 0) {
                const prev = turn.steps[realIdx]!;
                turn.steps[realIdx] = {
                  ...prev,
                  state: step.ok === false ? "error" : "done",
                  ...(step.target ? { target: step.target } : {}),
                  ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
                };
              } else {
                turn.steps.push({
                  id: `${step.name}-${turn.steps.length}`,
                  name: step.name,
                  label: step.label ?? step.name,
                  state: step.ok === false ? "error" : "done",
                  ...(step.target ? { target: step.target } : {}),
                  ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
                });
              }
            }
            scheduleStream();
          },
        });
        if (streamRaf) { cancelRafFn(streamRaf); streamRaf = 0; }
        const reply = typeof rawOut === "string" ? rawOut : rawOut.reply;
        const truncated = typeof rawOut === "string" ? false : Boolean(rawOut.truncated);
        const pendingMeta = typeof rawOut === "string" ? undefined : rawOut.pendingMeta;
        if (!reply.trim()) throw new Error("模型没有返回内容（空回答）");
        const fullThinking = turn.rawThinking || turn.thinking;
        const finalSteps = turn.steps.map((s) => ({ ...s, state: s.state === "running" ? "done" as const : s.state }));
        const settled = liveTurns.get(startedKey) === turn;
        if (!settled) {
          // already aborted/replaced
        } else if (alive() && turn.attached && !turn.onSettle) {
          patchLast((m) => {
            const { partial: _drop, status: _status, ...rest } = m;
            return {
              ...rest,
              content: reply,
              ...(fullThinking ? { thinking: fullThinking } : {}),
              ...(finalSteps.length ? { steps: finalSteps } : {}),
              ...(truncated ? { truncated: true } : { truncated: undefined }),
              ...(pendingMeta !== undefined ? { pendingMeta } : {}),
            };
          });
          liveTurns.delete(startedKey);
        } else if (turn.onSettle) {
          turn.onSettle({ reply, thinking: fullThinking, steps: finalSteps, truncated, pendingMeta }, null);
          liveTurns.delete(startedKey);
        } else {
          detachSettle(startedKey, turn, reply, truncated);
          liveTurns.delete(startedKey);
        }
      } catch (e) {
        if (streamRaf) { cancelRafFn(streamRaf); streamRaf = 0; }
        const settled = liveTurns.get(startedKey) === turn;
        const msgText = e instanceof Error ? e.message : "对话失败";
        if (settled && turn.onSettle) {
          turn.onSettle(null, msgText);
          liveTurns.delete(startedKey);
        } else if (settled && !turn.attached) {
          liveTurns.delete(startedKey);
        } else if (settled) {
          const superseded = abortRef.current !== null && abortRef.current !== ac;
          if (!superseded && keyRef.current === startedKey) {
            setMsgs((m) => {
              const last = m[m.length - 1];
              if (!last || last.role !== "assistant") return m;
              if (last.content) return m.map((msg, i) => (i === m.length - 1 ? { ...msg, status: undefined } : msg));
              return m.slice(0, m[m.length - 2]?.role === "user" ? -2 : -1);
            });
            if (!ac.signal.aborted && !(e instanceof Error && e.name === "AbortError")) {
              setErr(msgText);
              setFailedAttempt({ text: q, decorate, key: startedKey });
            }
          }
          liveTurns.delete(startedKey);
        }
      } finally {
        if (submittingRef.current === ac) submittingRef.current = null;
        if (abortRef.current === ac) {
          abortRef.current = null;
          setLoading(false);
        }
      }
    },
    [setMsgs],
  );

  const submit = useCallback(
    async (text: string, decorate?: (q: string) => string) => {
      const q = text.trim();
      if (!q || loading || submittingRef.current) return;
      await dispatchTurn(q, decorate);
    },
    [dispatchTurn, loading],
  );

  const regenerate = useCallback(
    async (decorate?: (q: string) => string) => {
      if (loading || submittingRef.current) return;
      const cur = chatRef.current;
      if (cur.key !== keyRef.current) return;
      const completed = completeTurns(cur.msgs);
      if (completed.length < 2 || completed[completed.length - 1]?.role !== "assistant") return;
      const ask = completed[completed.length - 2];
      if (!ask || ask.role !== "user") return;
      const prefix = completed.slice(0, -2);
      const next = nextEpoch(keyRef.current, epochRef.current);
      if (writeText(EPOCH_KEY + keyRef.current, String(next))) {
        epochRef.current = next;
        setEpoch(next);
      }
      await dispatchTurn(ask.content, decorate, prefix, sessionId(keyRef.current, epochRef.current));
    },
    [dispatchTurn, loading],
  );

  const editAndResend = useCallback(
    async (msgIndex: number, newText: string, decorate?: (q: string) => string) => {
      const q = newText.trim();
      if (!q || loading || submittingRef.current) return;
      const cur = chatRef.current;
      if (cur.key !== keyRef.current) return;
      const target = cur.msgs[msgIndex];
      if (!target || target.role !== "user") return;
      const prefix = completeTurns(cur.msgs.slice(0, msgIndex));
      const next = nextEpoch(keyRef.current, epochRef.current);
      if (writeText(EPOCH_KEY + keyRef.current, String(next))) {
        epochRef.current = next;
        setEpoch(next);
      }
      await dispatchTurn(q, decorate, prefix, sessionId(keyRef.current, epochRef.current));
    },
    [dispatchTurn, loading],
  );

  const continueLast = useCallback(
    async (decorate?: (q: string) => string) => {
      if (loading || submittingRef.current) return;
      const cur = chatRef.current;
      if (cur.key !== keyRef.current) return;
      const last = cur.msgs[cur.msgs.length - 1];
      if (!last || last.role !== "assistant" || !last.truncated) return;
      const anchor = last.content.slice(-240).trim();
      const prompt = `请紧接刚才被截断的末尾继续写完，不要重复前文。前文末尾片段如下：\n…${anchor}`;
      await dispatchTurn(prompt, decorate);
    },
    [dispatchTurn, loading],
  );

  const patchPendingMeta = useCallback(
    (msgIndex: number, updater: (prev: unknown) => unknown) => {
      setMsgs((m) =>
        m.map((msg, i) => (i === msgIndex ? { ...msg, pendingMeta: updater(msg.pendingMeta) } : msg)),
      );
    },
    [setMsgs],
  );

  const retryLast = useMemo(() => {
    if (!failedAttempt || failedAttempt.key !== key || loading) return null;
    return async () => {
      if (loading || submittingRef.current) return;
      await dispatchTurn(failedAttempt.text, failedAttempt.decorate);
    };
  }, [dispatchTurn, failedAttempt, key, loading]);

  return {
    msgs: chat.msgs,
    key: chat.key,
    loading,
    err,
    info: [storageWarning, info].filter(Boolean).join(" ") || null,
    submit,
    clear,
    abort,
    regenerate,
    editAndResend,
    continueLast,
    retryLast,
    patchPendingMeta,
  };
}
