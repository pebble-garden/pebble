import { parseArgs } from 'node:util'
import { CheckFailed, ImportRefused, importLegacy } from './import.js'

// pnpm --filter @pebble/backend import:legacy --from <old database url> --to <new database url>

const { values } = parseArgs({ options: { from: { type: 'string' }, to: { type: 'string' } } })
if (!values.from || !values.to) {
  console.error('Usage: import:legacy --from <old database url> --to <new database url>')
  process.exit(2)
}

try {
  const report = await importLegacy({ from: values.from, to: values.to })
  console.log(report.format())
  console.log('\nImport committed.')
} catch (error) {
  if (!(error instanceof ImportRefused || error instanceof CheckFailed)) throw error
  console.error(error.message)
  process.exit(1)
}
