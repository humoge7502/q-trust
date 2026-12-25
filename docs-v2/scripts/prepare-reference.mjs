// Generate the VitePress reference from the canonical MkDocs Markdown.
// Generated output is disposable and never committed.
import { readFile, mkdir, copyFile, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = resolve(root, '../docs')
const output = join(root, 'reference')
const publicOutput = join(root, 'public/reference')
const sections = JSON.parse(await readFile(join(root, 'reference-pages.json'), 'utf8'))
const pages = sections.flatMap(section => section.items.map(item => item.path))
const assets = ['case-studies/demo_cbom_example_com.json']

function safePath(base, path) {
  const full = resolve(base, path)
  const rel = relative(base, full)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Invalid reference path: ${path}`)
  }
  return full
}

if (new Set(pages).size !== pages.length || pages.some(path => !path.endsWith('.md'))) {
  throw new Error('Reference manifest contains duplicate or non-Markdown pages')
}
// Check every input before touching generated output.
for (const path of [...pages, ...assets]) {
  if (!(await stat(safePath(source, path))).isFile()) throw new Error(`Not a file: ${path}`)
}

for (const folder of [output, publicOutput]) {
  await rm(folder, { recursive: true, force: true })
  await mkdir(folder, { recursive: true })
}
for (const [paths, destination] of [[pages, output], [assets, publicOutput]]) {
  for (const path of paths) {
    const target = safePath(destination, path)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(safePath(source, path), target)
  }
}
console.log(`Prepared ${pages.length} canonical reference pages and ${assets.length} data asset(s)`)
