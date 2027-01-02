import { readFileSync } from 'node:fs'

export const arch = process.platform === 'linux' && /^ID=arch$/m.test(readFileSync('/etc/os-release', 'utf8'))
