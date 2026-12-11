/**
 * 「这是部署者的数据」标注 + 「不实的本地化声明」棘轮(2026-10-16 负责人决策:**维持公开**)。
 *
 * 🔴 背景:站点公开、没有登录,而自选 / 持仓 / 研报 / 研究记录 / 提醒都存在**服务端台账**里 ——
 *    任何访客都能看到、也能新增(删除只对部署者开放)。负责人决定不加登录,那就必须**在页面上**说清楚:
 *    ① 这些页面都要有 OwnerDataNotice("部署者的数据 / 任何访客能看到 / 删除只对部署者")。
 *    ② 不许再出现"数据只存本地、不上传"这类**不实声明** —— 在这套部署上它明确是错的
 *       (自选与笔记都写进 `/ledger`;旧文案会让访客以为写的东西别人看不见)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const SRC = path.resolve(import.meta.dirname, "../src");

/** 读 src 下的文件;**只接受 src 内的相对路径**(边界校验:这条测试是唯一读文件的地方) */
function read(rel: string): string {
  const target = path.resolve(SRC, rel);
  if (!target.startsWith(SRC + path.sep)) throw new Error(`越界路径(只允许 src 内):${rel}`);
  return fs.readFileSync(target, "utf8");
}

/** 展示部署者台账数据的页面/组件:每处都要有标注 */
const OWNER_DATA_SPOTS: [string, string][] = [
  ["verticals/finance/pages/Watchlist.tsx", "自选股"],
  ["verticals/finance/pages/Portfolio.tsx", "持仓"],
  ["verticals/finance/pages/Calendar.tsx", "事件日历(来自自选与持仓)"],
  ["verticals/finance/pages/Inbox.tsx", "提醒与收件箱"],
  ["verticals/finance/pages/MyReports.tsx", "我的研报"],
  ["verticals/finance/pages/Notes.tsx", "研究记录"],
  ["verticals/finance/pages/Research.tsx", "研究运行记录"],
  ["verticals/finance/components/HomeDashboard.tsx", "自选与持仓"],
];

test("每个展示部署者台账的页面都挂了「这是部署者的数据」标注", () => {
  for (const [file, what] of OWNER_DATA_SPOTS) {
    const text = read(file);
    assert.match(text, /<OwnerDataNotice what="/, `${file} 缺 OwnerDataNotice`);
    assert.ok(text.includes(`<OwnerDataNotice what="${what}"`), `${file} 的 what 应是「${what}」`);
    assert.match(text, /import \{ OwnerDataNotice \} from "@\/components\/ui\/OwnerDataNotice";/, `${file} 缺 import`);
  }
  // 组件本身要清楚区分已登录隔离工作区与访客只读态
  const notice = read("verticals/finance/components/ui/OwnerDataNotice.tsx");
  for (const phrase of ["私人隔离工作区", "访客只读提示", "物理隔离", "不会跨账号共享", "私密"]) {
    assert.ok(notice.includes(phrase), `OwnerDataNotice 要说明「${phrase}」`);
  }
});

test("隔离空间提示跟随真实角色（visitor / user / admin），不向访客承诺写权限", async () => {
  const originalFetch = globalThis.fetch;
  try {
    await withRenderer(async (r) => {
      const { OwnerDataNotice } = await r.load("/src/verticals/finance/components/ui/OwnerDataNotice.tsx");
      const { fetchAuth } = await r.load("/src/verticals/finance/lib/auth.ts");

      globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, role: "visitor" }));
      await fetchAuth(true);
      const visitorText = textOf(r.html(OwnerDataNotice, { what: "自选与持仓" }));
      assert.match(visitorText, /访客只读提示：.*自选与持仓.*登录后使用/);
      assert.match(visitorText, /当前身份：访客/);
      assert.match(visitorText, /私密/);

      globalThis.fetch = async () => new Response(JSON.stringify({
        ok: true,
        role: "user",
        user: { id: "u_1234567890abcdef", username: "alice", display_name: "Alice", role: "user", status: "active", daily_chat_limit: 20, daily_deep_limit: 1, report_quota_mb: 50, created_at: "2026-11-24T00:00:00Z", last_login_at: null },
      }));
      await fetchAuth(true);
      const userText = textOf(r.html(OwnerDataNotice, { what: "自选与持仓" }));
      assert.match(userText, /私人隔离工作区：.*自选与持仓.*专属于当前账号（\s*Alice\s*）/);
      assert.match(userText, /物理隔离/);

      globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, role: "admin", admin_user: "owner" }));
      await fetchAuth(true);
      const adminText = textOf(r.html(OwnerDataNotice, { what: "自选与持仓" }));
      assert.match(adminText, /私人隔离工作区：.*管理员（\s*owner\s*）/);
      assert.match(adminText, /物理隔离/);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("🔴 不许再出现「数据只存本地、不上传」这类不实声明(这套部署上自选/笔记都存在服务端台账)", () => {
  const offenders: string[] = [];
  for (const [file] of OWNER_DATA_SPOTS) {
    const text = read(file);
    for (const m of text.matchAll(/[^\n]*(只存本地|不上传|只在你本机)[^\n]*/g)) {
      const line = text.slice(0, m.index ?? 0).split("\n").length;
      offenders.push(`${file}:${line} → ${m[0].trim().slice(0, 80)}`);
    }
  }
  assert.deepEqual(offenders, [], `这些地方在声称"只存本地/不上传",而实际写进了服务端台账:\n${offenders.join("\n")}`);
});
