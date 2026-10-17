/**
 * 取数目标值的选项注入硬化（2026-10-17）。
 *
 * 取数 / 工具是**不经 shell** 的 argv 直启，所以不存在 shell 注入；剩下的一类是
 * "值被目标脚本的 argparse 当成选项"：`--symbol <value>` 里的 value 若以 `-` 开头，
 * 会被解析成另一个选项（最坏是让脚本报错、行为与调用方以为的不同）。
 * 这里钉住：任何 kind 的 symbol 都不许以 `-` 开头；raw/关键词类也不例外。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import "../src/finance/register.ts";
import { assertSymbol, ServiceError } from "../src/service.ts";

test("symbol 不许以 - 开头:任何 kind 都挡(命令选项注入的形态)", () => {
  for (const kind of ["cn6", "us", "hk", "global", "raw", "none"]) {
    for (const bad of ["-o", "--output=/tmp/x", "-", "-1"]) {
      assert.throws(
        () => assertSymbol(bad, kind),
        (e: unknown) => e instanceof ServiceError && e.code === "bad_symbol",
        `${kind} 接受了 ${bad}`,
      );
    }
  }
});

test("正常的代码/指数/期货/关键词照常放行(内部连字符不受影响)", () => {
  assert.equal(assertSymbol("300308", "cn6"), "300308");
  assert.equal(assertSymbol("00700.HK", "hk"), "00700.HK");
  assert.equal(assertSymbol("sh510050", "raw"), "sh510050");
  assert.equal(assertSymbol("RB0", "raw"), "RB0");
  assert.equal(assertSymbol("净利润", "raw"), "净利润");
  assert.equal(assertSymbol('"HBM4"', "raw"), '"HBM4"');
});
