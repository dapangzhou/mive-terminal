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
  // 组件本身要说清三件事(别只有一句含糊的提示)
  const notice = read("verticals/finance/components/ui/OwnerDataNotice.tsx");
  for (const phrase of ["部署者", "任何访客都能看到", "删除", "公开"]) {
    assert.ok(notice.includes(phrase), `OwnerDataNotice 要说明「${phrase}」`);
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
