/**
 * 日历视图截图（本机调试用，不属于插件包）。
 *
 * 打开预览 → 日历：月（深/浅）、周、日各一张；再截一张「点条目定位源笔记」，
 * 验证 F-65 不是 toast 而是真的定位。
 * 用法：DSH_HEAVY_PROFILE=heavy-m5-cn2 node dev/shot-calendar.mjs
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

def check(page):
    err = page.query_selector('.tend-preview-error')
    if err:
        print('PREVIEW ERROR:', err.inner_text(), file=sys.stderr)
        sys.exit(2)

def shot(browser, skin, name, mode=None, prep=None):
    page = browser.new_page(viewport={'width': 1440, 'height': 940}, device_scale_factor=1)
    page.set_default_timeout(20000)
    page.goto(f'file://{root}/dev/preview.html?skin={skin}&view=calendar', wait_until='load')
    page.wait_for_selector('.tend-root .tend-calendar', timeout=20000)
    page.wait_for_timeout(700)
    check(page)
    if mode:
        page.click(f'.tend-root [data-tend-calendar-mode="{mode}"]')
        page.wait_for_timeout(400)
        check(page)
    if prep:
        prep(page)
        page.wait_for_timeout(500)
        check(page)
    out = out_dir / name
    page.screenshot(path=str(out))
    print(out)
    page.close()

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path=os.environ.get('SHOT_CHROMIUM') or '/opt/ungoogled-chromium/chrome',
        args=['--no-sandbox', '--disable-dev-shm-usage'],
    )

    shot(browser, 'dark', 'stage3D-calendar-month-dark.png', mode='month')
    shot(browser, 'light', 'stage3D-calendar-month-light.png', mode='month')
    shot(browser, 'dark', 'stage3D-calendar-week-dark.png', mode='week')
    shot(browser, 'light', 'stage3D-calendar-week-light.png', mode='week')
    shot(browser, 'dark', 'stage3D-calendar-day-dark.png', mode='day')
    shot(browser, 'light', 'stage3D-calendar-day-light.png', mode='day')

    # F-65：点日模式里的一条任务，验证真的定位到源笔记（预览里由 shim 显示浮条）
    def jump(page):
        page.click('.tend-root [data-tend-calendar-mode="day"]')
        page.wait_for_timeout(300)
        page.click('.tend-root .tend-calendar-block-untimed .tend-calendar-dayentry')
        page.wait_for_selector('#tend-preview-jump.tend-on', timeout=8000)

    shot(browser, 'light', 'stage3D-calendar-jump-light.png', prep=jump)

    # 点日期下钻到日模式（月 → 日），验证不是 toast
    def drill(page):
        page.click('.tend-root [data-tend-calendar-mode="month"]')
        page.wait_for_timeout(300)
        # 点「今天」格的日期数字：格内中心可能落在某条条目上（那会跳源笔记）
        page.click('.tend-root .tend-calendar-cell-today .tend-calendar-daynum')
        page.wait_for_selector('.tend-root .tend-calendar-dayview', timeout=8000)
        page.wait_for_timeout(300)

    shot(browser, 'light', 'stage3D-calendar-drill-light.png', prep=drill)

    browser.close()
`;

const result = spawnSync(
  '/workspace/.venv-pw/bin/python',
  ['-c', py, root],
  { stdio: 'inherit', timeout: 180_000, env: process.env },
);
process.exit(result.status ?? 1);
