/**
 * 周待办截图（本机调试用，不属于插件包）。
 *
 * 打开预览 → 周待办视图，深 / 浅各一张；再截一张下一周（验证翻页不是占位数据）。
 * 用法：node dev/shot-week.mjs
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);

const py = String.raw`
import sys, os, pathlib
from playwright.sync_api import sync_playwright

root = sys.argv[1]
out_dir = pathlib.Path(root) / '.shots' / 'stage3'
out_dir.mkdir(parents=True, exist_ok=True)

shots = [('dark', 'stage3B-week-dark.png'), ('light', 'stage3B-week-light.png')]

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path=os.environ.get('SHOT_CHROMIUM') or '/opt/ungoogled-chromium/chrome',
        args=['--no-sandbox', '--disable-dev-shm-usage'],
    )
    for skin, name in shots:
        page = browser.new_page(viewport={'width': 1440, 'height': 900}, device_scale_factor=1)
        page.set_default_timeout(20000)
        page.goto(f'file://{root}/dev/preview.html?skin={skin}&view=week', wait_until='load')
        page.wait_for_selector('.tend-root .tend-week', timeout=20000)
        page.wait_for_selector('.tend-root .tend-week-col', timeout=20000)
        page.wait_for_timeout(800)
        err = page.query_selector('.tend-preview-error')
        if err:
            print('PREVIEW ERROR:', err.inner_text(), file=sys.stderr)
            sys.exit(2)
        out = out_dir / name
        page.screenshot(path=str(out))
        print(out)
        page.close()

    # 翻到下一周：只应有真实任务 / 空列，不应出现「例行事项」占位
    page = browser.new_page(viewport={'width': 1440, 'height': 900}, device_scale_factor=1)
    page.set_default_timeout(20000)
    page.goto(f'file://{root}/dev/preview.html?skin=light&view=week', wait_until='load')
    page.wait_for_selector('.tend-root .tend-week-col', timeout=20000)
    page.click('.tend-root [data-tend-week-next]')
    page.wait_for_timeout(400)
    body = page.inner_text('.tend-root .tend-week')
    if '例行' in body:
        print('PLACEHOLDER LEAKED INTO NEXT WEEK', file=sys.stderr)
        sys.exit(3)
    out = out_dir / 'stage3B-week-next-light.png'
    page.screenshot(path=str(out))
    print(out)
    page.close()
    browser.close()
`;

const result = spawnSync(
  '/workspace/.venv-pw/bin/python',
  ['-c', py, root],
  { stdio: 'inherit', timeout: 120_000, env: process.env },
);
process.exit(result.status ?? 1);
