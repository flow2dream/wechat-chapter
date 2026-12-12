import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

function writeAppFrontendVersion(enabled) {
  return {
    name: 'app-frontend-version',
    apply: 'build',
    writeBundle(options) {
      if (!enabled || !options.dir) return;
      const version = JSON.parse(readFileSync(resolve('src/app/version.json'), 'utf8'));
      writeFileSync(resolve(options.dir, 'version.json'), `${JSON.stringify({ version: version.version })}\n`);
      const html = resolve(options.dir, 'app.html');
      if (existsSync(html)) copyFileSync(html, resolve(options.dir, 'index.html'));
    },
  };
}

export default defineConfig(({ mode }) => {
  const app = mode === 'capacitor';
  return {
    plugins: [react(), writeAppFrontendVersion(app)],
    base: app ? './' : '/',
    build: app ? {
      outDir: 'dist-app',
      emptyOutDir: true,
      rollupOptions: { input: resolve('app.html') },
    } : {
      // 将复盘和写稿共用的 Markdown 渲染依赖单独缓存。
      rollupOptions: { output: { manualChunks: { markdown: ['marked', 'dompurify'] } } },
    },
    server: {
      port: 5173,
      proxy: { '/api': 'http://localhost:3001' },
    },
  };
});
