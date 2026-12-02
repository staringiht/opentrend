/**
 * 人生热力图截图（本机调试用，不属于插件包）。
 *
 * 打开预览 → 人生热力图：深 / 浅各一张；再截一张「点格子筛选出该周任务」，
 * 验证 F-69 是真的列表而不是一句 toast。
 * 用法：DSH_HEAVY_PROFILE=heavy-m5-cn2 node dev/shot-life.mjs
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

def shot(browser, skin, name, prep=None):
    page = browser.new_page(viewport={'width': 1440, 'height': 940}, device_scale_factor=1)
    page.set_default_timeout(20000)
    page.goto(f'file://{root}/dev/preview.html?skin={skin}&view=life', wait_until='load')
    page.wait_for_selector('.tend-root .tend-life [data-tend-life-week]', timeout=20000)
    page.wait_for_timeout(600)
    check(page)
    if prep:
        prep(page)
        page.wait_for_timeout(400)
        check(page)
    out = out_dir / name
    page.screenshot(path=str(out))
    print(out)
    page.close()

def pick_busy(page):
    """点一个有完成记录的格子（count > 0），并悬停显示 tooltip。"""
    page.eval_on_selector(
        '.tend-root .tend-life',
        """el => {
          const cells = [...el.querySelectorAll('[data-tend-life-week]')];
          const busy = cells.filter(c => Number(c.dataset.tendLifeCount) > 0);
          const target = busy[Math.min(busy.length - 1, Math.floor(busy.length / 2))] || cells[cells.length - 1];
          target.click();
          target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        }""",
    )

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path=os.environ.get('SHOT_CHROMIUM') or '/opt/ungoogled-chromium/chrome',
        args=['--no-sandbox', '--disable-dev-shm-usage'],
    )

    shot(browser, 'dark', 'stage3E-life-dark.png')
    shot(browser, 'light', 'stage3E-life-light.png')
    shot(browser, 'light', 'stage3E-life-week-light.png', prep=pick_busy)

    browser.close()
`;

const result = spawnSync('/workspace/.venv-pw/bin/python', ['-c', py, root], {
  stdio: 'inherit',
  timeout: 180_000,
  env: process.env,
});
process.exit(result.status ?? 1);
