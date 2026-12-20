// Compares two folders of screenshots from screens.mjs pixel by pixel.
//
//   node .claude/skills/qa/scripts/compare.mjs <before dir> <after dir> <diff dir>
//
// Prints one line per shot that differs (changed pixels, or a changed page size) and writes a
// diff picture for it into <diff dir>: changed pixels red over a faded copy of the before shot.
// Shots present on one side only are listed too. When both sides have the computed styles of a
// shot (SCREENS_STYLES=1), it also lists the elements whose computed style differs, with the
// properties that changed. Exit status 1 when anything differs.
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
let styleDiffs = 0
for (const name of [...left].filter(name => right.has(name)).sort()) {
  const file = name.replace(/\.png$/, '.styles.json')
  if (!existsSync(join(before, file)) || !existsSync(join(after, file))) continue
  const a = JSON.parse(readFileSync(join(before, file), 'utf8')), b = JSON.parse(readFileSync(join(after, file), 'utf8'))
  const style = (side, key) => side.elements[key] === undefined ? null : side.table[side.elements[key]]
  const changed = []
  for (const key of new Set([...Object.keys(a.elements), ...Object.keys(b.elements)])) {
    const x = style(a, key), y = style(b, key)
    if (x === y) continue
    if (x === null || y === null) { changed.push(`${key}: only ${x === null ? 'after' : 'before'}`); continue }
    const props = text => new Map(Object.entries(JSON.parse(text)))
    const p = props(x), q = props(y)
    const diff = [...new Set([...p.keys(), ...q.keys()])].filter(prop => p.get(prop) !== q.get(prop)).map(prop => `${prop} ${p.get(prop)} -> ${q.get(prop)}`)
    changed.push(`${key}: ${diff.join(', ')}`)
  }
  if (!changed.length) continue
  styleDiffs++
  console.log(`${name.replace(/\.png$/, '')}: computed style differs on ${changed.length} elements\n  ${changed.slice(0, 5).join('\n  ')}`)
}
console.log(`${same} identical, ${differing} differ${styleDiffs ? `, ${styleDiffs} with computed style differences` : ''}`)
if (styleDiffs) process.exitCode = 1
if (!existsSync(diffs) || differing) process.exitCode = 1
