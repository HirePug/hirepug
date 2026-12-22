import { resetDatabase } from '../test/database.ts'

await resetDatabase(process.env.DATABASE_URL ?? '')
