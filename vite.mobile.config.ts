import fs from 'fs';
import path from 'path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * Renames the emitted `dist-mobile/mobile.html` to `dist-mobile/index.html`
 * so Capacitor's Android WebView loads the dedicated mobile bundle cleanly.
 */
function renameMobileEntryHtml(): Plugin {
  let outDir = 'dist-mobile';
  return {
    name: 'finpulse-mobile-entry-html',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const resolvedOutDir = path.resolve(import.meta.dirname, outDir);
      const srcHtml = path.join(resolvedOutDir, 'mobile.html');
      const destHtml = path.join(resolvedOutDir, 'index.html');
      if (fs.existsSync(srcHtml)) {
        if (fs.existsSync(destHtml)) {
          fs.unlinkSync(destHtml);
        }
        fs.renameSync(srcHtml, destHtml);
      }
    },
  };
}

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [react(), tailwindcss(), renameMobileEntryHtml()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
    },
  },
  build: {
    outDir: 'dist-mobile',
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(import.meta.dirname, 'mobile.html'),
    },
  },
});
