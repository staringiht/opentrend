/**
 * 截图脚本（本机调试用，不属于插件包）。
 *
 * 用 Python playwright 的 chromium 打开 dev/preview.html，等首页渲染完成后截图。
 * 用法：node dev/screenshot.mjs <view> <outName>
 * 环境：
 *   SHOT_SKINS=dark,light  要截的皮肤，默认两张都截
 *   SHOT_MODE=modal        截图前先点开首页第一张便签（验证模态）
 *   SHOT_CHROMIUM=...      指定 chromium 可执行文件
 *   SHOT_VIEWPORT=1280x800 视口尺寸（宽x高），默认与原脚本一致
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const view = process.argv[2] ?? 'home';
const name = process.argv[3] ?? view;
const skins = (process.env.SHOT_SKINS ?? 'dark,light').split(',').filter(Boolean);

const py = String.raw`
import sys, os, pathlib
from playwright.sync_api import sync_playwright

root = sys.argv[1]
view = sys.argv[2]
name = sys.argv[3]
skins = sys.argv[4].split(',')
viewport = sys.argv[5].split('x')
vw, vh = int(viewport[0]), int(viewport[1])
out_dir = pathlib.Path(root) / '.shots' / 'stage2'
out_dir.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    exec_path = os.environ.get('SHOT_CHROMIUM') or '/opt/ungoogled-chromium/chrome'
    browser = p.chromium.launch(
        executable_path=exec_path,
        args=['--no-sandbox', '--disable-dev-shm-usage'],
    )
    for skin in skins:
        page = browser.new_page(viewport={'width': vw, 'height': vh}, device_scale_factor=1)
        page.set_default_timeout(15000)
        url = f'file://{root}/dev/preview.html?skin={skin}&view={view}'
        page.goto(url, wait_until='load')
        page.wait_for_selector('.tend-root .tend-home, .tend-root .tend-view', timeout=15000)
        page.wait_for_timeout(900)
        if os.environ.get('SHOT_MODE') == 'modal':
            page.click('.tend-root .tend-sticky')
            page.wait_for_selector('.tend-modal')
            page.wait_for_timeout(300)
        err = page.query_selector('.tend-preview-error')
        if err:
            print('PREVIEW ERROR:', err.inner_text(), file=sys.stderr)
        out = out_dir / f'{name}-{skin}.png'
        page.screenshot(path=str(out))
        print(out)
        page.close()
    browser.close()
`;

const result = spawnSync(
  '/workspace/.venv-pw/bin/python',
  ['-c', py, root, view, name, skins.join(','), process.env.SHOT_VIEWPORT ?? '1280x800'],
  { stdio: 'inherit', timeout: 60_000 },
);
process.exit(result.status ?? 1);
