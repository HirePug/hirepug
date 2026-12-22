import { databaseUrl, resetDatabase, testDatabase } from './database.ts'

export default () => resetDatabase(databaseUrl(testDatabase))
