// Compares two folders of screenshots from screens.mjs pixel by pixel.
//
//   node .claude/skills/qa/scripts/compare.mjs <before dir> <after dir> <diff dir>
//
// Prints one line per shot that differs (changed pixels, or a changed page size) and writes a
// diff picture for it into <diff dir>: changed pixels red over a faded copy of the before shot.
// Shots present on one side only are listed too. Exit status 1 when anything differs.
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const tools = createRequire(join(project, 'qa/.tools/package.json'))
const { PNG } = tools('pngjs')
const pixelmatch = (await import(tools.resolve('pixelmatch'))).default

const [before, after, diffs] = process.argv.slice(2)
if (!diffs) throw new Error('usage: compare.mjs <before dir> <after dir> <diff dir>')
mkdirSync(diffs, { recursive: true })

const pngs = dir => new Set(readdirSync(dir).filter(name => name.endsWith('.png')))
const left = pngs(before), right = pngs(after)
let differing = 0, same = 0
for (const name of [...new Set([...left, ...right])].sort()) {
  if (!left.has(name) || !right.has(name)) {
    console.log(`${name}: only in ${left.has(name) ? 'before' : 'after'}`)
    differing++
    continue
  }
  const a = PNG.sync.read(readFileSync(join(before, name)))
  const b = PNG.sync.read(readFileSync(join(after, name)))
  if (a.width !== b.width || a.height !== b.height) {
    console.log(`${name}: size ${a.width}x${a.height} -> ${b.width}x${b.height}`)
    differing++
    continue
  }
  const diff = new PNG({ width: a.width, height: a.height })
  const changed = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: 0 })
  if (!changed) { same++; continue }
  console.log(`${name}: ${changed} pixels differ`)
  writeFileSync(join(diffs, name), PNG.sync.write(diff))
  differing++
}
console.log(`${same} identical, ${differing} differ`)
if (!existsSync(diffs) || differing) process.exitCode = 1
