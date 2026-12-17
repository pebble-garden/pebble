import { migrate } from './migrate.js'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required')
await migrate(url, line => console.log(line))
console.log('database is up to date')
