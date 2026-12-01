import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { APP_CONFIG } from './src/config/app';

/**
 * Base path the app is served from.
 *  - GitHub Pages project site: BASE_PATH=/<RepoName>/  (set by .github/workflows/deploy.yml)
 *  - Custom domain, Cloudflare Pages, local dev: "/" (default)
 * Must start and end with "/".
 */
const BASE = normaliseBase(process.env.BASE_PATH ?? '/');

function normaliseBase(b: string): string {
  let s = b.trim() || '/';
  if (!s.startsWith('/')) s = `/${s}`;
  if (!s.endsWith('/')) s = `${s}/`;
  return s;
}

/**
 * GitHub Pages has no rewrite rules. It serves 404.html for unknown paths, so a
 * copy of index.html there makes deep links (/projects/<id>) load the app.
 * Harmless on Cloudflare Pages, where public/_redirects takes precedence.
 */
function spaFallback404(): Plugin {
  return {
    name: 'spa-fallback-404',
    apply: 'build',
    closeBundle() {
      const dist = resolve(__dirname, 'dist');
      if (existsSync(resolve(dist, 'index.html'))) copyFileSync(resolve(dist, 'index.html'), resolve(dist, '404.html'));
    },
  };
}

export default defineConfig({
  base: BASE,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // 'prompt' = never auto-reload. The user applies updates from the banner,
      // and the banner refuses while writes are pending (see Banners.tsx).
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icons/*.png', 'icons/*.svg'],
      manifest: {
        name: APP_CONFIG.name,
        short_name: APP_CONFIG.shortName,
        description: APP_CONFIG.description,
        theme_color: APP_CONFIG.themeColor,
        background_color: APP_CONFIG.backgroundColor,
        display: 'standalone',
        orientation: 'any',
        id: BASE,
        start_url: BASE,
        scope: BASE,
        icons: [
          { src: `${BASE}icons/icon-192.png`, sizes: '192x192', type: 'image/png' },
          { src: `${BASE}icons/icon-512.png`, sizes: '512x512', type: 'image/png' },
          { src: `${BASE}icons/icon-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell only. Project data lives in IndexedDB and is NEVER put in a
        // HTTP response cache.
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        globIgnores: ['404.html'],
        navigateFallback: `${BASE}index.html`,
        cleanupOutdatedCaches: true,
        clientsClaim: false,
        skipWaiting: false,
        runtimeCaching: [],
      },
    }),
    spaFallback404(),
  ],
  test: {
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    onConsoleLog: () => false,
  },
});
