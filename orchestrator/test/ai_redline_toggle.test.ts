import test from "node:test";
import assert from "node:assert/strict";

import { aiRedlineDisabled, gatePatterns } from "../src/config.ts";
import { complianceGate } from "../src/gate.ts";
import { applyGate } from "../src/chat.ts";
import "../src/finance/register.ts";

test("私人部署可关闭 AI 产出红线，但默认仍开启", () => {
  const old = process.env.VRA_AI_REDLINE;
  try {
    delete process.env.VRA_AI_REDLINE;
    assert.equal(aiRedlineDisabled(), false);
    assert.ok(gatePatterns().length > 0);

    process.env.VRA_AI_REDLINE = "off";
    assert.equal(aiRedlineDisabled(), true);
    assert.deepEqual(gatePatterns(), []);
    const advice = "建议建仓并设置目标价 120 元。";
    assert.equal(complianceGate(advice).ok, true);
    assert.deepEqual(applyGate(advice), { reply: advice, redacted: 0 });
  } finally {
    if (old === undefined) delete process.env.VRA_AI_REDLINE;
    else process.env.VRA_AI_REDLINE = old;
  }
});
