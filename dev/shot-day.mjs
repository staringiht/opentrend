/**
 * 日待办截图（本机调试用，不属于插件包）。
 *
 * 打开预览 → 日待办视图，深 / 浅各一张；再截一张空态（?day=empty）。
 * 用法：node dev/shot-day.mjs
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

shots = [
    ('dark', '', 'stage3A-day-dark.png'),
    ('light', '', 'stage3A-day-light.png'),
    ('light', '&day=empty', 'stage3A-day-empty-light.png'),
]

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path=os.environ.get('SHOT_CHROMIUM') or '/opt/ungoogled-chromium/chrome',
        args=['--no-sandbox', '--disable-dev-shm-usage'],
    )
    for skin, extra, name in shots:
        page = browser.new_page(viewport={'width': 1280, 'height': 900}, device_scale_factor=1)
        page.set_default_timeout(20000)
        page.goto(f'file://{root}/dev/preview.html?skin={skin}&view=day{extra}', wait_until='load')
        page.wait_for_selector('.tend-root .tend-day', timeout=20000)
        page.wait_for_timeout(800)
        err = page.query_selector('.tend-preview-error')
        if err:
            print('PREVIEW ERROR:', err.inner_text(), file=sys.stderr)
        out = out_dir / name
        page.screenshot(path=str(out))
        print(out)
        page.close()
    browser.close()
`;

const result = spawnSync('/workspace/.venv-pw/bin/python', ['-c', py, root], {
  stdio: 'inherit',
  timeout: 90_000,
});
process.exit(result.status ?? 1);
