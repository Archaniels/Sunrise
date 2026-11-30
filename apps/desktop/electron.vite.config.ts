import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

const DESKTOP_ROOT = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = resolve(DESKTOP_ROOT, '../..');
const SHARED_ENTRY = resolve(REPO_ROOT, 'packages/shared/src/index.ts');
const DESKTOP_OUT = resolve(REPO_ROOT, 'out/desktop');

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@sunrise/shared': SHARED_ENTRY,
      },
    },
    build: {
      outDir: resolve(DESKTOP_OUT, 'main'),
      rollupOptions: {
        input: {
          index: resolve(DESKTOP_ROOT, 'src/main/index.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@sunrise/shared': SHARED_ENTRY,
      },
    },
    build: {
      outDir: resolve(DESKTOP_OUT, 'preload'),
      rollupOptions: {
        input: {
          index: resolve(DESKTOP_ROOT, 'src/preload/index.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(DESKTOP_ROOT, 'src/renderer'),
    resolve: {
      alias: {
        '@sunrise/shared': SHARED_ENTRY,
      },
    },
    build: {
      outDir: resolve(DESKTOP_OUT, 'renderer'),
      rollupOptions: {
        input: {
          index: resolve(DESKTOP_ROOT, 'src/renderer/index.html'),
        },
      },
    },
  },
});
