import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts"; // 测试文件也是入口:插件要先注册
import { createApiServer } from "../src/api.ts";
import { ledgerKinds, ledgerLabels, ledgerSnapshot, ledgerUpsert, ServiceError, type ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOKEN = "t".repeat(32);

function tmpCtx(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-ledger-api-"));
  return {
    ctx: { repoRoot: REPO, dataRoot, python: "python3", node: process.execPath },
    cleanup: () => fs.rmSync(dataRoot, { recursive: true, force: true }),
  };
}

test("service:台账快照只读取选择的种类，重复归并且未选损坏文件不干扰", () => {
  const t = tmpCtx();
  try {
    const watch = ledgerUpsert(t.ctx, { kind: "watch", record: { symbol: "300308" } });
    ledgerUpsert(t.ctx, { kind: "position", record: { symbol: "300308", shares: 1, cost: 1 } });
    fs.writeFileSync(path.join(t.ctx.dataRoot, "ledger", "position.json"), "{broken");

    const selected = ledgerSnapshot(t.ctx, ["watch", "watch"]);
    assert.deepEqual(Object.keys(selected.records), ["watch"]);
    assert.deepEqual(selected.records.watch, [watch]);
    assert.deepEqual(Object.keys(selected.issues), []);
    assert.throws(
      () => ledgerSnapshot(t.ctx, ["not_declared"]),
      (error: unknown) => error instanceof ServiceError && error.code === "unknown_kind",
    );
  } finally { t.cleanup(); }
});

test("GET /ledger:无参数完整兼容；可按种类精简并明确处理查询错误、损坏与路径防护", async () => {
  const t = tmpCtx();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vra-ledger-api-outside-"));
  const watch = ledgerUpsert(t.ctx, { kind: "watch", record: { symbol: "300308" } });
  ledgerUpsert(t.ctx, { kind: "position", record: { symbol: "300308", shares: 1, cost: 1 } });
  const server = createApiServer(t.ctx, { token: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const get = (suffix: string) => fetch(`${base}${suffix}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  try {
    // 无查询参数继续给出既有的完整结构及完整元数据。
    const full = await get("/ledger");
    assert.equal(full.status, 200);
    const snapshot = ledgerSnapshot(t.ctx);
    const expected = JSON.parse(JSON.stringify({
      kinds: ledgerKinds(t.ctx), labels: ledgerLabels(t.ctx),
      records: snapshot.records, issues: snapshot.issues,
    }));
    assert.equal(await full.text(), JSON.stringify(expected));

    // 选择只读取并返回请求的种类；meta=0 保留稳定的空元数据结构，避免客户端判空分支。
    const compact = await get("/ledger?kinds=watch&meta=0");
    assert.equal(compact.status, 200);
    assert.deepEqual(await compact.json(), {
      kinds: {}, labels: { fields: {}, enums: {} }, records: { watch: [watch] }, issues: {},
    });
    const selectedWithMeta = await get("/ledger?kinds=watch");
    assert.equal(selectedWithMeta.status, 200);
    const selectedPayload = await selectedWithMeta.json() as { kinds: unknown; labels: unknown; records: Record<string, unknown>; issues: Record<string, unknown> };
    assert.equal(JSON.stringify(selectedPayload.kinds), JSON.stringify(ledgerKinds(t.ctx)));
    assert.equal(JSON.stringify(selectedPayload.labels), JSON.stringify(ledgerLabels(t.ctx)));
    assert.deepEqual(Object.keys(selectedPayload.records), ["watch"]);
    assert.deepEqual(selectedPayload.issues, {});

    // 逗号列表重复值按首次出现顺序合并，不重复读盘或重复输出。
    const duplicate = await get("/ledger?kinds=watch,watch&meta=0");
    assert.equal(duplicate.status, 200);
    assert.deepEqual(Object.keys((await duplicate.json() as { records: Record<string, unknown> }).records), ["watch"]);

    for (const [suffix, code] of [
      ["/ledger?kinds=", "bad_ledger_query"],
      ["/ledger?kinds=watch,", "bad_ledger_query"],
      ["/ledger?kinds=watch&kinds=watch", "bad_ledger_query"],
      ["/ledger?kinds=watch%20", "bad_ledger_query"],
      ["/ledger?meta=1", "bad_ledger_query"],
      ["/ledger?unknown=1", "bad_ledger_query"],
      ["/ledger?kinds=not_declared", "unknown_kind"],
    ] as const) {
      const response = await get(suffix);
      assert.equal(response.status, 400, suffix);
      assert.equal((await response.json() as { error: string }).error, code, suffix);
    }

    // 未选种类即使损坏，也不能阻塞精简响应；这证明没有悄悄退回全量扫描。
    const positionFile = path.join(t.ctx.dataRoot, "ledger", "position.json");
    fs.writeFileSync(positionFile, "{broken");
    const isolated = await get("/ledger?kinds=watch&meta=0");
    assert.equal(isolated.status, 200);
    assert.deepEqual(Object.keys((await isolated.json() as { records: Record<string, unknown> }).records), ["watch"]);

    // 已选文件的契约损坏继续原样返回记录和问题清单，二者指向同一条记录。
    const watchFile = path.join(t.ctx.dataRoot, "ledger", "watch.json");
    const checked = JSON.parse(fs.readFileSync(watchFile, "utf8")) as { records: { id: string; symbol: string }[] };
    checked.records[0]!.symbol = "../invalid";
    fs.writeFileSync(watchFile, JSON.stringify(checked));
    const flagged = await get("/ledger?kinds=watch&meta=0");
    assert.equal(flagged.status, 200);
    const flaggedPayload = await flagged.json() as { records: { watch: { id: string }[] }; issues: { watch: { id: string }[] } };
    assert.equal(flaggedPayload.records.watch.length, 1);
    assert.equal(flaggedPayload.issues.watch.length, 1);
    assert.equal(flaggedPayload.records.watch[0]!.id, flaggedPayload.issues.watch[0]!.id);

    // 无法解析的已选文件明确报错，且不删除、不覆盖用户数据。
    const corrupt = "{broken";
    fs.writeFileSync(watchFile, corrupt);
    const unreadable = await get("/ledger?kinds=watch&meta=0");
    assert.equal(unreadable.status, 400);
    assert.equal((await unreadable.json() as { error: string }).error, "corrupt");
    assert.equal(fs.readFileSync(watchFile, "utf8"), corrupt);

    // 选中的文件仍必须经过既有 safePath：链接不能引到数据区外。
    fs.rmSync(watchFile);
    const target = path.join(outside, "watch.json");
    fs.writeFileSync(target, JSON.stringify({ schema_version: 1, records: [] }));
    fs.symlinkSync(target, watchFile);
    const linked = await get("/ledger?kinds=watch&meta=0");
    assert.equal(linked.status, 400);
    assert.equal((await linked.json() as { error: string }).error, "path_symlink");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    t.cleanup();
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
