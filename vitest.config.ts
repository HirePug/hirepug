import { defineConfig } from 'vitest/config'
import pkg from './package.json' with { type: 'json' }
import { databaseUrl, testDatabase } from './test/database.ts'

export default defineConfig({
  resolve: { tsconfigPaths: true },
  define: { __HIREPUG_VERSION__: JSON.stringify(pkg.version) },
  test: {
    include: ['src/**/*.test.ts'],
    // Test files share one database.
    fileParallelism: false,
    globalSetup: './test/vitest-setup.ts',
    env: {
      APP_URL: 'http://localhost:3000',
      DATABASE_URL: databaseUrl(testDatabase),
      AUTH_SECRET: 'test-secret-test-secret-test-secret',
      WORKER_MODE: 'inline',
      SIGNUP_MODE: 'open',
      EMAIL_DRIVER: 'console',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      MICROSOFT_CLIENT_ID: '',
      MICROSOFT_CLIENT_SECRET: '',
      CUSTOM_DOMAINS_ENABLED: '',
      DNS_DRIVER: '',
    },
  },
})
