/**
 * 浏览器端纯前端文档导出与打印工具。
 */

export function safeFilename(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "mive-report";
}

export function downloadMarkdown(filename: string, markdown: string): void {
  const base = safeFilename(filename).replace(/\.md$/i, "");
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${base}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function printCurrentView(): void {
  window.print();
}
