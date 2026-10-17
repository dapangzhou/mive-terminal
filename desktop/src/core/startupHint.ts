/**
 * 启动失败页（`main.tsx` 的 `fatal`）那句提示。
 *
 * 🔴 只有**服务就跑在这台机器上**时，才该让人去跑 `scripts/start`：公开部署（mive.top）与 LAN 的
 *    访问者跑不了那条命令，也不该被告知去跑 —— 2026-10-16 实测踩过：公开站点的重启窗口里，
 *    页面上写着"macOS / Linux 请运行 scripts/start"，而用户根本没有那份脚本。
 * 🔴 独立成模块是为了能直接测：`main.tsx` 是入口，import 它就会真的去灌台账、挂 React。
 */
export function startupHint(hostname: string): string {
  return isLocalHost(hostname)
    ? "macOS / Linux 请运行 scripts/start；Windows 请运行 scripts\\start.cmd。"
    : "这是远端服务，稍后重试即可；若持续这样，请联系部署方。";
}

/** localhost / 127.0.0.1 / ::1 —— 页面与后端在同一台机器上（LAN IP 与公网域名都算"不是"） */
export function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}
