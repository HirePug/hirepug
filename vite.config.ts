import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'
import pkg from './package.json' with { type: 'json' }

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // The running version, see lib/version.ts.
  define: { __HIREPUG_VERSION__: JSON.stringify(pkg.version) },
  plugins: [
    nitro({
      preset: 'bun',
      // Serves the scripts and styles gzip- or brotli-compressed, ready-made.
      compressPublicAssets: { gzip: true, brotli: true },
      plugins: ['./src/server/startup.ts'],
      routeRules: {
        // Not longer: the address never changes on the websites that use it.
        '/embed.js': { headers: { 'Cache-Control': 'public, max-age=604800' } },
      },
    }),
    tailwindcss(),
    tanstackStart({
      importProtection: {
        client: { files: ['**/*.server.*', '**/src/server/**'] },
      },
    }),
    viteReact(),
  ],
})
