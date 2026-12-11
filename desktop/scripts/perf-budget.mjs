import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
const dist = path.resolve(import.meta.dirname, '../dist');
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const initial = new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^\"]+\.js)"/g)].map(m => m[1]));
if (!initial.size) throw new Error('找不到首页入口 JS，请先生产构建。');
let total = 0;
for (const asset of initial) {
 const data = fs.readFileSync(path.join(dist, asset.slice(1)));
 const gzip = gzipSync(data, { level: 9 }).length;
 total += gzip;
 console.log(`${asset}: raw=${data.length} gzip=${gzip}`);
}
const budget = 160 * 1024;
console.log(`首屏入口及预加载 JS gzip: ${total} bytes，预算 ${budget} bytes`);
if (total > budget) { console.error('入口 JS 超出性能预算。'); process.exitCode = 1; }
