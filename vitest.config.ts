import { defineConfig } from 'vitest/config'
import { databaseUrl, testDatabase } from './test/database.ts'

export default defineConfig({
  resolve: { tsconfigPaths: true },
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
    },
  },
})
