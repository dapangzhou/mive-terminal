/**
 * AI 对话历史云端同步服务（登录用户与管理员使用服务端 SQLite；访客仅保留浏览器本地存储）。
 */
import { backend, type CloudChatMessage, type CloudChatThread } from "./backend.ts";

export type { CloudChatMessage, CloudChatThread };

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingPayloads = new Map<string, CloudChatThread>();

export async function fetchCloudThreads(): Promise<CloudChatThread[]> {
  const res = await backend.chatsList();
  return Array.isArray(res.threads) ? res.threads : [];
}

export async function upsertCloudThread(thread: CloudChatThread): Promise<CloudChatThread> {
  const res = await backend.chatsSave({
    thread_id: thread.thread_id,
    title: thread.title,
    messages: thread.messages,
    created_at: thread.created_at,
    updated_at: thread.updated_at,
  });
  return res.thread;
}

export async function removeCloudThread(threadId: string): Promise<boolean> {
  const timer = pendingTimers.get(threadId);
  if (timer) {
    clearTimeout(timer);
    pendingTimers.delete(threadId);
  }
  pendingPayloads.delete(threadId);
  const res = await backend.chatsDelete(threadId);
  return res.deleted;
}

export function scheduleCloudThreadSave(thread: CloudChatThread, delayMs = 600): void {
  const prev = pendingTimers.get(thread.thread_id);
  if (prev) clearTimeout(prev);
  pendingPayloads.set(thread.thread_id, thread);
  const timer = setTimeout(() => {
    pendingTimers.delete(thread.thread_id);
    const latest = pendingPayloads.get(thread.thread_id);
    pendingPayloads.delete(thread.thread_id);
    if (!latest) return;
    void upsertCloudThread(latest).catch(() => {
      /* 网络抖动不打断本地交互 */
    });
  }, delayMs);
  pendingTimers.set(thread.thread_id, timer);
}

export async function flushCloudThreadSaves(): Promise<void> {
  const entries = [...pendingPayloads.entries()];
  for (const [id, t] of entries) {
    const timer = pendingTimers.get(id);
    if (timer) clearTimeout(timer);
    pendingTimers.delete(id);
    pendingPayloads.delete(id);
    await upsertCloudThread(t).catch(() => {});
  }
}
