import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  casing: 'snake_case',
  dialect: 'postgresql',
  schema: './src/server/db/schema.ts',
  out: './drizzle',
})
