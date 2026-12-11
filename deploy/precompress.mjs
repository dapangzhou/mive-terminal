// 给 dist 里的文本类静态件生成 .gz(9) 与 .br(11)，供 nginx gzip_static / brotli_static 直出。
// 2026-10-27 全审：此前只有 .gz，brotli 只能每次请求动态压（2 核机器上烧 CPU，且比预压大 ~15%）。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
const root = process.argv[2] || "dist";
const EXT = new Set([".js", ".css", ".html", ".svg", ".xml", ".webmanifest", ".txt"]);
let n = 0, gz = 0, br = 0;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!EXT.has(path.extname(e.name))) continue;
    if (/\.(gz|br)$/.test(e.name)) continue;
    const buf = fs.readFileSync(p);
    fs.writeFileSync(p + ".gz", zlib.gzipSync(buf, { level: 9 }));
    fs.writeFileSync(p + ".br", zlib.brotliCompressSync(buf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY },
    }));
    n++; gz += fs.statSync(p + ".gz").size; br += fs.statSync(p + ".br").size;
  }
};
walk(root);
console.log(`precompress: ${n} 文件 · gz=${(gz / 1048576).toFixed(2)}MB · br=${(br / 1048576).toFixed(2)}MB`);
