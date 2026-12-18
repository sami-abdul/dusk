import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const marker = 'node_modules/';
          const lastIdx = id.lastIndexOf(marker);
          if (lastIdx === -1) return undefined;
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
          return undefined;
        },
      },
    },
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
