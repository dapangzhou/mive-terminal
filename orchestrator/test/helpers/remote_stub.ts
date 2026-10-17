// 测试用 HTTP 桩:提供 /fetch 的最小实现(返回预置信封),不碰真实服务。
import http from "node:http";

export interface StubResponse {
  status: number;
  body: Buffer;
}

/** 起一个只按顺序应答的桩服务;返回 base URL 与关闭函数。 */
export async function startOneShotStub(replies: StubResponse[]): Promise<{ url: string; close: () => void; hits: number }> {
  let hits = 0;
  const server = http.createServer((req, res) => {
    const reply = replies[Math.min(hits, replies.length - 1)]!;
    hits += 1;
    req.resume();
    req.on("end", () => {
      res.writeHead(reply.status, { "Content-Type": "application/json", "Content-Length": String(reply.body.length) });
      res.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  return { url: `http://127.0.0.1:${addr.port}`, close: () => server.close(), get hits() { return hits; } };
}

/** 造一个 /fetch 成功响应体。 */
export function fetchOk(runId: string, envelope: Record<string, unknown>): StubResponse {
  return {
    status: 200,
    body: Buffer.from(JSON.stringify({ ok: true, exit: 2, seconds: 0.3, run_dir: `/tmp/fetch-service/${runId}`, envelope }), "utf8"),
  };
}
