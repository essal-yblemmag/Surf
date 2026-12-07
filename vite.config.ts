import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // GitHub Pages serves the app from /<repo>/, the dev server from /. The
  // deploy workflow sets BASE_PATH; everything (router, PWA, assets) follows.
  base: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.BASE_PATH ?? '/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      devOptions: { enabled: false },
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'SurfSpots',
        short_name: 'SurfSpots',
        description: 'Private surf spots with historical satellite swell viewer',
        theme_color: '#f4f1ea',
        background_color: '#f4f1ea',
        display: 'standalone',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        // App shell only — satellite/API data is cached in IndexedDB by the app itself.
        globPatterns: ['**/*.{js,css,html,svg,webmanifest}'],
        navigateFallback: 'index.html',
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ],
  // SkyFi's platform API has no browser CORS — the dev/preview server proxies it.
  // strictPort: all of the user's data is keyed to the origin (localhost:5173);
  // silently moving to :5174 when the port is busy would open an EMPTY app.
  server: {
    strictPort: true,
    proxy: {
      '/skyfi-api': {
        target: 'https://app.skyfi.com',
        changeOrigin: true,
        rewrite: (p: string) => p.replace(/^\/skyfi-api/, '/platform-api'),
      },
    },
  },
  preview: {
    strictPort: true,
    proxy: {
      '/skyfi-api': {
        target: 'https://app.skyfi.com',
        changeOrigin: true,
        rewrite: (p: string) => p.replace(/^\/skyfi-api/, '/platform-api'),
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
