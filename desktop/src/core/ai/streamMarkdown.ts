/**
 * 流式渲染辅助纯函数：自适应吐字节拍、围栏代码感知分块、未闭合语法补全预览。
 */

/** 按待渲染字符积压量计算本帧推进步长，兼顾首字响应与吞吐 */
export function smoothStepChars(pending: number): number {
  if (pending <= 0) return 0;
  if (pending <= 8) return Math.min(pending, 2);
  if (pending <= 32) return Math.ceil(pending / 5);
  if (pending <= 120) return Math.ceil(pending / 4);
  return Math.ceil(pending / 3);
}

function parseFenceOpen(trimmed: string): { ch: "`" | "~"; len: number } | null {
  const m = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  const marker = m[1]!;
  const info = m[2] ?? "";
  const ch = marker[0] as "`" | "~";
  if (ch === "`" && info.includes("`")) return null;
  return { ch, len: marker.length };
}

function isFenceClose(trimmed: string, fence: { ch: "`" | "~"; len: number }): boolean {
  const re = new RegExp(`^${fence.ch}{${fence.len},}[ \\t]*$`);
  return re.test(trimmed);
}

/** 将累积文本按顶层空行拆分为已闭合块（stableBlocks）与当前仍在生长的尾块（activeBlock） */
export function splitStreamingMarkdown(text: string): { stableBlocks: string[]; activeBlock: string } {
  if (!text) return { stableBlocks: [], activeBlock: "" };
  const lines = text.split("\n");
  const stableBlocks: string[] = [];
  let buf: string[] = [];
  let fence: { ch: "`" | "~"; len: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!fence) {
      const opened = parseFenceOpen(trimmed);
      if (opened) {
        fence = opened;
        buf.push(line);
        continue;
      }
      if (!trimmed && i < lines.length - 1) {
        if (buf.some((l) => l.trim() !== "")) {
          stableBlocks.push(buf.join("\n"));
          buf = [];
        }
        continue;
      }
      buf.push(line);
    } else {
      buf.push(line);
      if (isFenceClose(trimmed, fence)) {
        fence = null;
      }
    }
  }

  return { stableBlocks, activeBlock: buf.join("\n") };
}

/** 为正在流式生长的尾块补充临时闭合符，减少星号与反引号闪烁 */
export function closeIncompleteMarkdown(md: string): string {
  if (!md) return md;
  const lines = md.split("\n");
  let fence: { ch: "`" | "~"; len: number } | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!fence) {
      const opened = parseFenceOpen(trimmed);
      if (opened) fence = opened;
    } else if (isFenceClose(trimmed, fence)) {
      fence = null;
    }
  }
  if (fence) {
    return `${md}\n${fence.ch.repeat(fence.len)}`;
  }

  let out = md;
  const lastIdx = out.lastIndexOf("\n");
  const tail = lastIdx >= 0 ? out.slice(lastIdx + 1) : out;
  const backtickRuns = tail.match(/`+/g) ?? [];
  const singleTicks = backtickRuns.filter((r) => r.length === 1).length;
  if (singleTicks % 2 === 1 && !/\s$/.test(tail)) {
    out += "`";
    return out;
  }

  const boldMatches = tail.match(/\*\*/g) ?? [];
  if (boldMatches.length % 2 === 1 && !/\s$/.test(tail)) {
    out += tail.endsWith("*") ? "*" : "**";
  }
  return out;
}
