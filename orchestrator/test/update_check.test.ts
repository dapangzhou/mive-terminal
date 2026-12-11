import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RELEASES_API, RELEASES_LIST_API, RELEASE_PAGE, isNewer, parseVersion, releaseUrl, updateAction, updateStatus, type UpdateDeps } from "../src/update_check.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "mive-upd-"));
function deps(over: Partial<UpdateDeps> = {}): UpdateDeps {
  return { repoRoot: tmp(), dataRoot: tmp(), env: {}, current: "2.2.7", ...over };
}

test("新版提示:版本号只认 x.y.z(可带 v),预发布 / 看不懂的不比", () => {
  assert.deepEqual(parseVersion("v2.10.0"), [2, 10, 0]);
  assert.deepEqual(parseVersion(" 2.1.3 "), [2, 1, 3]);
  for (const bad of ["2.1", "2.1.0-beta.1", "latest", "", null, 2, "v2.1.0\n<script>"]) assert.equal(parseVersion(bad), null, String(bad));
  assert.ok(isNewer("2.10.0", "2.9.9"), "按数字比,不按字符串");
  assert.ok(isNewer("v3.0.0", "2.99.99"));
  assert.ok(!isNewer("2.0.0", "2.0.0"));
  assert.ok(!isNewer("1.9.9", "2.0.0"));
  assert.ok(!isNewer("2.1.0", "unknown"), "当前版本读不到就不提示");
});

test("独立部署模式:彻底断开上游更新源,不发外部请求且不含原作者仓库地址", async () => {
  assert.equal(RELEASES_API, "");
  assert.equal(RELEASES_LIST_API, "");
  assert.equal(RELEASE_PAGE, "");
  assert.equal(releaseUrl("v2.3.0"), "");
  const calls: string[] = [];
  const d = deps({
    fetchImpl: (async (u: RequestInfo | URL) => {
      calls.push(String(u));
      throw new Error("should not fetch");
    }) as typeof fetch,
  });
  const s = await updateStatus(d);
  assert.equal(calls.length, 0);
  assert.equal(s.enabled, false);
  assert.equal(s.env_disabled, true);
  assert.equal(s.update_available, false);
  assert.equal(s.latest, null);
  assert.equal(s.error, null);
  assert.equal(s.current, "2.2.7");
  assert.equal(s.install, "source");

  fs.writeFileSync(path.join(d.repoRoot, "package-info.json"), JSON.stringify({ kind: "portable" }));
  assert.equal((await updateStatus(d)).install, "portable");

  const src = fs.readFileSync(new URL("../src/update_check.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /simonlin1212|dapangzhou|Vibe-Research|VibeResearch|api\.github\.com/i);
});

test("updateAction 保留动作参数校验,合法动作返回独立部署禁用态", async () => {
  const d = deps();
  for (const body of [{ action: "check" }, { action: "disable" }, { action: "enable" }, { action: "skip", version: "2.3.0" }]) {
    const v = await updateAction(d, body);
    assert.equal(v.env_disabled, true);
    assert.equal(v.update_available, false);
    assert.equal(v.latest, null);
  }
  await assert.rejects(updateAction(d, { action: "skip", version: "latest" }), /版本号看不懂/);
  await assert.rejects(updateAction(d, { action: "nuke" }), /action 只能是/);
});
