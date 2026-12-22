import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [
    nitro({
      preset: 'bun',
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
