import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'

const roots = new Set([
  '.claude', '.github', 'backend', 'deploy', 'docs', 'frontend', 'infra', 'prototypes', 'scripts', 'shared',
  '.dockerignore', '.env.example', '.envrc', '.gitignore', 'AGENTS.md', 'CLAUDE.md', 'README.md',
  'compose.yaml', 'eslint.config.js', 'flake.lock', 'flake.nix', 'knip.json', 'package.json',
  'pnpm-lock.yaml', 'pnpm-workspace.yaml',
])
const clientAreas = new Set([
  'auth', 'data', 'design', 'features', 'mobile', 'platform', 'web',
  'flags.ts', 'main.tsx', 'renderProduct.tsx',
])
// Include new work before staging. Ignore deleted and local-only files.
const files = new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { encoding: 'utf8' }).split('\0').filter(file => file && existsSync(file)))
const paths = new Set(files)
for (const file of files) {
  for (let dir = dirname(file); !paths.has(dir); dir = dirname(dir)) paths.add(dir)
}
let errors = 0
function report(file, reason) {
  console.error(file + ' — ' + reason)
  errors++
}

function checkLinks(file) {
  const markdown = readFileSync(file, 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```.*$/gm, '').replace(/`[^`\n]*`/g, '')
  for (const [, link] of markdown.matchAll(/\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)) {
    if (/^(?:[a-z]+:|\/\/)/i.test(link)) continue
    const target = link.split(/[?#]/)[0]
    if (!target) continue
    try {
      const path = join(target.startsWith('/') ? '.' : dirname(file), decodeURIComponent(target)).replace(/\/$/, '')
      if (!paths.has(path)) report(file, 'missing link target ' + link)
    } catch {
      report(file, 'invalid URL encoding in ' + link)
    }
  }
}

const assets = new Map()
for (const file of files) {
  const [root, section, area] = file.split('/')
  if (!roots.has(root)) report(file, 'choose an existing area or document the new root in AGENTS.md and this check')
  if (root === 'frontend' && section === 'src' && !clientAreas.has(area))
    report(file, 'choose a client area listed in AGENTS.md')
  if (/(^|\/)(node_modules|dist|coverage|\.gradle|\.terraform|test-results|playwright-report|__pycache__|\.vite|\.cache|build|tmp|scratch)(\/|$)|\.(log|apk|aab|tsbuildinfo|bak|tmp|pyc|swp)$|~$/.test(file))
    report(file, 'generated or temporary output belongs outside tracked code')
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(file) && !/^(backend\/test|frontend\/tests\/(unit|app|design|review)|scripts)\//.test(file))
    report(file, 'move test to its owner’s test directory')
  if (file.endsWith('.md')) checkLinks(file)
  if (file.startsWith('frontend/public/')) {
    if (!['brand', 'icons', 'illustrations', 'garden', 'samples', 'favicon.ico', 'site.webmanifest'].includes(area))
      report(file, 'choose a public asset folder listed in AGENTS.md')
    const bytes = readFileSync(file)
    const sameSize = assets.get(bytes.length) ?? []
    const duplicate = sameSize.find(asset => bytes.equals(asset.bytes))
    if (duplicate) report(file, 'reuse identical public asset ' + duplicate.file)
    else sameSize.push({ file, bytes })
    assets.set(bytes.length, sameSize)
  }
}
if (errors) process.exitCode = 1
else console.log('Checked repository layout, public assets and local Markdown paths in ' + files.size + ' files.')
