import { defineConfig, type Plugin } from 'vitest/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/** 与生产 esbuild 的 png dataurl loader 对齐，测试才能断言 img.src。 */
function pngDataUrlPlugin(): Plugin {
  return {
    name: 'tend-png-dataurl',
    enforce: 'pre',
    load(id) {
      const file = id.split('?')[0];
      if (!file.endsWith('.png')) return null;
      const buf = fs.readFileSync(file);
      const src = `data:image/png;base64,${buf.toString('base64')}`;
      return `export default ${JSON.stringify(src)};`;
    },
  };
}

export default defineConfig({
  plugins: [pngDataUrlPlugin()],
  resolve: {
    // 源码是 TS，但仓库里同时存在构建产物 main.js / dev/preview.js；
    // 测试导入 `../main` 时必须解析到 main.ts，而不是打包后的 main.js。
    extensions: ['.ts', '.mts', '.js', '.mjs', '.json'],
    alias: {
      // 测试里不加载真实 obsidian 包（它没有运行时实现）；
      // 所有 obsidian 依赖都收敛在 src/storage/vaultPort.ts 的类型导入里。
      obsidian: path.join(rootDir, 'dev/obsidian-shim.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
    environment: 'node',
    globals: false,
    reporters: ['default'],
  },
});
