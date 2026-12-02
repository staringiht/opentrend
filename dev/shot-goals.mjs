/**
 * 目标拆解 / 甘特截图（本机调试用，不属于插件包）。
 *
 * 打开预览 → 项目视图 → 选「晨间工作台」→ 目标拆解 / 任务视图各截深浅两张。
 * 用法：node dev/shot-goals.mjs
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

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path=os.environ.get('SHOT_CHROMIUM') or '/opt/ungoogled-chromium/chrome',
        args=['--no-sandbox', '--disable-dev-shm-usage'],
    )
    for skin in ('dark', 'light'):
        page = browser.new_page(viewport={'width': 1280, 'height': 900}, device_scale_factor=1)
        page.set_default_timeout(20000)
        page.goto(f'file://{root}/dev/preview.html?skin={skin}&view=project', wait_until='load')
        page.wait_for_selector('.tend-root .tend-pjcard', timeout=20000)
        page.wait_for_timeout(500)
        page.click('.tend-root [data-tend-project="Tend/项目/晨间工作台.md"]')
        page.wait_for_timeout(300)
        page.click('.tend-root [data-tend-tab="goals"]')
        page.wait_for_timeout(600)
        err = page.query_selector('.tend-preview-error')
        if err:
            print('PREVIEW ERROR:', err.inner_text(), file=sys.stderr)
        page.screenshot(path=str(out_dir / f'stage2D-goals-{skin}.png'))
        print(out_dir / f'stage2D-goals-{skin}.png')
        page.click('.tend-root [data-tend-tab="tasks"]')
        page.wait_for_timeout(700)
        page.screenshot(path=str(out_dir / f'stage2D-gantt-{skin}.png'))
        print(out_dir / f'stage2D-gantt-{skin}.png')
        page.close()
    browser.close()
`;

const result = spawnSync('/workspace/.venv-pw/bin/python', ['-c', py, root], {
  stdio: 'inherit',
  timeout: 90_000,
});
process.exit(result.status ?? 1);
