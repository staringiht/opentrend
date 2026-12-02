/**
 * dev 预览的 jsdom 冒烟脚本：不开浏览器也能验证「插件入口 → 视图壳」整条链路。
 * 用法：node dev/smoke.mjs（需先 npm run build:preview）
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const bundle = readFileSync(path.join(here, 'preview.js'), 'utf8');

const dom = new JSDOM(
  '<!DOCTYPE html><html><body class="theme-light"><div id="tend-preview-mount"></div></body></html>',
  { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/dev/preview.html?skin=light&view=home' },
);

const { window } = dom;
window.eval(bundle);

// 等 boot() 的微任务跑完
await new Promise((resolve) => setTimeout(resolve, 200));

const root = window.document.querySelector('.tend-root');
if (!root) {
  const error = window.document.querySelector('.tend-preview-error');
  console.error(error ? error.textContent : '未渲染 .tend-root');
  process.exit(1);
}

const title = root.querySelector('.tend-view-title')?.textContent;
const views = root.querySelectorAll('.tend-view').length;
const groups = root.querySelectorAll('.tend-gbtn').length;
const navItems = root.querySelectorAll('.tend-nav-item').length;
console.log(JSON.stringify({ title, views, groups, navItems }, null, 2));
process.exit(0);
