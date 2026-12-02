/**
 * 月 / 年待办截图（本机调试用，不属于插件包）。
 *
 * 打开预览 → 月待办 / 年待办，深浅各一张；再截一张下钻、一张跨年翻页、
 * 一张空月，验证不是占位数据。
 * 用法：DSH_HEAVY_PROFILE=heavy-m5-cn2 node dev/shot-month-year.mjs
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

def shot(browser, skin, view, name, prep=None, selector='.tend-root'):
    page = browser.new_page(viewport={'width': 1440, 'height': 940}, device_scale_factor=1)
    page.set_default_timeout(20000)
    page.goto(f'file://{root}/dev/preview.html?skin={skin}&view={view}', wait_until='load')
    page.wait_for_selector(selector, timeout=20000)
    page.wait_for_timeout(700)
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

    shot(browser, 'dark', 'month', 'stage3C-month-dark.png', selector='.tend-root .tend-month')
    shot(browser, 'light', 'month', 'stage3C-month-light.png', selector='.tend-root .tend-month')

    # 下钻：点今天这一格（真实今天，不写死 12 号）
    def drill(page):
        page.click('.tend-root .tend-month-cell-today')
        page.wait_for_selector('.tend-root .tend-month-drill:not([hidden])', timeout=10000)

    shot(browser, 'light', 'month', 'stage3C-month-drill-light.png', prep=drill,
         selector='.tend-root .tend-month')

    # 空月：一直往前翻，直到标题出现「本月 0 / 0」且格内没有任何任务标记。
    # 不写死翻页次数：预览数据会随「今天」与年份任务变化，靠结果判定才是真空月。
    def empty_month(page):
        meta = page.locator('.tend-root .tend-month-meta')
        for _ in range(30):
            if '本月 0 / 0' in meta.inner_text():
                break
            page.click('.tend-root [data-tend-month-prev]')
            page.wait_for_timeout(80)
        else:
            raise RuntimeError('翻了 30 个月仍未出现空月，无法截真正的空月')
        marked = page.locator('.tend-root .tend-month-marks .tend-month-mark').count()
        if marked:
            raise RuntimeError(f'空月仍有 {marked} 条任务标记，拒绝把它当空月截图')

    shot(browser, 'light', 'month', 'stage3C-month-empty-light.png', prep=empty_month,
         selector='.tend-root .tend-month')

    shot(browser, 'dark', 'year', 'stage3C-year-dark.png', selector='.tend-root .tend-year')
    shot(browser, 'light', 'year', 'stage3C-year-light.png', selector='.tend-root .tend-year')

    # 点月卡进入月待办（验证 F-60 是真下钻）
    def drill_month(page):
        page.click('.tend-root .tend-year-card[data-tend-year-month="3"]')
        page.wait_for_selector('.tend-root .tend-view-month .tend-month', timeout=10000)

    shot(browser, 'light', 'year', 'stage3C-year-drill-light.png', prep=drill_month,
         selector='.tend-root .tend-year')

    browser.close()
`;

const result = spawnSync(
  '/workspace/.venv-pw/bin/python',
  ['-c', py, root],
  { stdio: 'inherit', timeout: 150_000, env: process.env },
);
process.exit(result.status ?? 1);
