/// <reference types="vitest/config" />
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { brandShell } from './vite/brand-shell';
import { compressedCopies } from './vite/compressed-copies';
import { leastText } from './vite/least-text';

export default defineConfig({
  plugins: [brandShell(), react(), tailwindcss(), compressedCopies()],
  css: { postcss: { plugins: [leastText()] } },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // PDF first-page previews are not bundled: see src/lib/pdfjs-stub.ts
      'pdfjs-dist': path.resolve(__dirname, './src/lib/pdfjs-stub.ts'),
    },
  },
  build: {
    // One stylesheet. The page loads its parts ahead, and when the stylesheet of a part gets lost on
    // the way, Vite does not load it again: that part would open without its looks.
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        // Every chunk stays under 500 kB: vendors by family, shared UI kits apart from the entry,
        // and the heavy artifact viewers (CSV, lightbox, HTML preview) load on demand.
        manualChunks(id) {
          const marker = 'node_modules/';
          const lastIdx = id.lastIndexOf(marker);
          if (lastIdx === -1) {
            if (id.includes('/src/components/liquid-glass/')) return 'glass-ui';
            if (
              id.includes('/src/components/ui/') ||
              id.includes('/src/hooks/use-fluid-hover') ||
              id.includes('/src/hooks/use-merge-split') ||
              id.includes('/src/components/fluid-hover-highlight')
            ) {
              return 'fluid-ui';
            }
            return undefined;
          }
          const pkg = id.slice(lastIdx + marker.length);
          if (
            pkg.startsWith('react/') ||
            pkg.startsWith('react-dom/') ||
            pkg.startsWith('scheduler/')
          ) {
            return 'react-vendor';
          }
          if (
            pkg.startsWith('motion/') ||
            pkg.startsWith('framer-motion/') ||
            pkg.startsWith('motion-dom/') ||
            pkg.startsWith('motion-utils/')
          ) {
            return 'motion-vendor';
          }
          if (pkg.startsWith('@ui-sdk/')) {
            return 'glass-vendor';
          }
          if (pkg.startsWith('lucide-react/')) {
            return 'icons-vendor';
          }
          if (pkg.startsWith('@radix-ui/') || pkg.startsWith('@floating-ui/')) {
            return 'radix-vendor';
          }
          if (
            /^(react-markdown|remark-|rehype-|micromark|mdast-|hast-|unist-|unified|vfile|bail|trough|devlop|decode-named-character-reference|character-entities|property-information|space-separated-tokens|comma-separated-tokens|html-url-attributes|markdown-table|ccount|escape-string-regexp|longest-streak|zwitch|is-plain-obj|trim-lines|estree-util-is-identifier-name|style-to-js|style-to-object|inline-style-parser|extend)/.test(
              pkg
            )
          ) {
            return 'markdown-vendor';
          }
          return undefined;
        },
      },
    },
  },
  test: {
    // Times show on the viewer's clock. Tests pin one zone so they read the same on every machine;
    // tests for other zones name the zone themselves.
    env: { TZ: 'Asia/Karachi' },
  },
  server: {
    port: 8475,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8470',
        changeOrigin: true,
      },
    },
  },
});
