/**
 * 2F 截图：循环任务（含批量模式）、搜索面板、视图跳转面板、甘特修复后小时轴。
 *
 * 只用 playwright + chromium 打开 dev/preview.html，不写死演示数据。
 * 用法：node dev/shot-stage2f.mjs
 * 环境：
 *   SHOT_CHROMIUM=...   指定 chromium 可执行文件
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
out_dir = pathlib.Path(root) / '.shots' / 'stage2'
out_dir.mkdir(parents=True, exist_ok=True)


def shot(browser, skin, view, name, prepare=None, viewport=(1280, 900)):
    page = browser.new_page(
        viewport={'width': viewport[0], 'height': viewport[1]}, device_scale_factor=1
    )
    page.set_default_timeout(20000)
    try:
        page.goto(f'file://{root}/dev/preview.html?skin={skin}&view={view}', wait_until='load')
        page.wait_for_selector('.tend-root .tend-view', timeout=20000)
        page.wait_for_timeout(700)
        if prepare:
            prepare(page)
            page.wait_for_timeout(400)
        err = page.query_selector('.tend-preview-error')
        if err:
            print('PREVIEW ERROR:', err.inner_text(), file=sys.stderr)
        out = out_dir / f'{name}-{skin}.png'
        page.screenshot(path=str(out))
        print(out)
    finally:
        page.close()


def prep_bulk(page):
    page.click('.tend-root [data-tend-recur-bulk]')
    page.wait_for_selector('.tend-root [data-tend-recur-bulkbar]:not([hidden])')
    # 每点一次都会重绘列表，因此用 locator 重新解析节点，避免 ElementHandle 失效
    page.locator('.tend-root .tend-rcard').nth(0).click()
    page.wait_for_timeout(250)
    page.locator('.tend-root .tend-rcard').nth(1).click()
    page.wait_for_timeout(250)


def prep_search(page):
    page.click('.tend-root [data-tend-search-open]')
    page.wait_for_selector('.tend-root .tend-panel')
    page.wait_for_timeout(500)


def prep_palette(page):
    page.click('.tend-root [data-tend-palette-open]')
    page.wait_for_selector('.tend-root [data-tend-palette-view]')
    page.wait_for_timeout(300)


def prep_gantt(page):
    page.wait_for_selector('.tend-root .tend-pjcard', timeout=20000)
    page.click('.tend-root [data-tend-project="Tend/项目/晨间工作台.md"]')
    page.wait_for_timeout(300)
    page.click('.tend-root [data-tend-tab="tasks"]')
    page.wait_for_selector('.tend-root [data-tend-hour-axis]', timeout=20000)
    page.wait_for_timeout(600)
    # 真实 UI 里甘特限高 clamp(...,600px)，624px 的小时轴在容器内纵向滚动。
    # 截图需要一次看全 00:00–24:00，因此仅在截图页把容器限高放开（不改插件样式）。
    page.evaluate(
        "() => { const g = document.querySelector('.tend-root .tend-pjgantt');"
        " if (g) { g.style.maxHeight = 'none'; g.scrollTop = 0; } }"
    )
    page.wait_for_timeout(200)
    axis = page.query_selector('.tend-root [data-tend-hour-axis]')
    height = axis.evaluate('el => el.style.height')
    labels = [el.inner_text() for el in page.query_selector_all(
        '.tend-root [data-tend-hour-label]')]
    print('HOUR AXIS:', height, labels)


with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path=os.environ.get('SHOT_CHROMIUM') or '/opt/ungoogled-chromium/chrome',
        args=['--no-sandbox', '--disable-dev-shm-usage'],
    )
    try:
        for skin in ('dark', 'light'):
            shot(browser, skin, 'recur', 'stage2E-recur', prep_bulk)
        shot(browser, 'light', 'recur', 'stage2E-search', prep_search)
        shot(browser, 'dark', 'recur', 'stage2E-palette', prep_palette)
        # 甘特轴 26px/小时 × 24 小时 = 624px，视口放到 1400 才能整轴 00:00–24:00 入镜
        for skin in ('dark', 'light'):
            shot(browser, skin, 'project', 'stage2D-gantt-postFix', prep_gantt, (1280, 1400))
    finally:
        browser.close()
`;

const result = spawnSync('/workspace/.venv-pw/bin/python', ['-c', py, root], {
  stdio: 'inherit',
  timeout: 120_000,
});
process.exit(result.status ?? 1);
