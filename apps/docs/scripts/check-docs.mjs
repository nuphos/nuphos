import { readFile, readdir, access } from 'node:fs/promises'
import path from 'node:path'
import { compile } from '@mdx-js/mdx'

const root = process.cwd()
const config = JSON.parse(await readFile(path.join(root, 'docs.json'), 'utf8'))
const failures = []
async function files(dir) {
  const result = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const target = path.join(dir, entry.name)
    if (entry.isDirectory()) result.push(...(await files(target)))
    else if (entry.name.endsWith('.mdx')) result.push(target)
  }
  return result
}
const pages = await files(root)
const slugs = new Set(
  pages.map((file) =>
    path
      .relative(root, file)
      .replace(/\.mdx$/, '')
      .split(path.sep)
      .join('/'),
  ),
)
const redirects = new Map((config.redirects ?? []).map((r) => [r.source, r.destination]))
function resolveRedirect(target) {
  const seen = new Set()
  for (;;) {
    if (seen.has(target)) throw new Error(`redirect cycle at ${target}`)
    seen.add(target)
    if (redirects.has(target)) {
      target = redirects.get(target)
      continue
    }
    const wildcard = [...redirects].find(
      ([source]) => source.endsWith('/:slug*') && target.startsWith(source.slice(0, -7) + '/'),
    )
    if (!wildcard) return target
    const [source, destination] = wildcard
    const prefix = source.slice(0, -':slug*'.length)
    target = destination.replace(':slug*', target.slice(prefix.length))
  }
}
async function checkTarget(from, raw) {
  if (!raw.startsWith('/') || raw.startsWith('//')) return
  let target
  try {
    target = resolveRedirect(raw.split(/[?#]/)[0])
  } catch (error) {
    failures.push(`${from}: ${error.message}`)
    return
  }
  if (!target || target === '/') return
  const relative = target.replace(/^\//, '').replace(/\/$/, '')
  if (slugs.has(relative)) return
  try {
    await access(path.join(root, relative))
  } catch {
    failures.push(`${from}: missing local target ${raw}`)
  }
}
let compiled = 0
for (const file of pages) {
  const from = path.relative(root, file)
  const source = await readFile(file, 'utf8')
  const frontmatter = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (
    !frontmatter ||
    !/^title:\s*\S/m.test(frontmatter[1]) ||
    !/^description:\s*\S/m.test(frontmatter[1])
  ) {
    failures.push(`${from}: title and description frontmatter required`)
  }
  const body = frontmatter ? source.slice(frontmatter[0].length) : source
  try {
    await compile({ value: body, path: from })
    compiled++
  } catch (error) {
    failures.push(`${from}: ${error.message}`)
  }
  // Ignore code examples: placeholders and shell paths are not site links.
  const prose = body.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '')
  for (const match of prose.matchAll(
    /\]\((\/[^\s)]+)(?:\s+"[^"]*")?\)|(?:href|src)=["'](\/[^"']+)["']/g,
  )) {
    await checkTarget(from, match[1] ?? match[2])
  }
}
const navKeys = [
  'languages',
  'versions',
  'products',
  'tabs',
  'dropdowns',
  'anchors',
  'groups',
  'pages',
  'menu',
]
function navPages(node) {
  if (typeof node === 'string') return [node]
  if (Array.isArray(node)) return node.flatMap(navPages)
  if (!node || typeof node !== 'object') return []
  const result = []
  if (typeof node.root === 'string') result.push(node.root)
  for (const key of navKeys) {
    if (key in node) result.push(...navPages(node[key]))
  }
  return result
}
const listed = new Set()
for (const slug of navPages(config.navigation)) {
  if (listed.has(slug)) failures.push(`navigation: duplicate page ${slug}`)
  listed.add(slug)
}
for (const slug of listed) if (!slugs.has(slug)) failures.push(`navigation: missing page ${slug}`)
// Historical URLs stay reachable without being recommended to new readers.
const legacy = new Set(['connectors/imessage'])
for (const slug of slugs)
  if (!listed.has(slug) && !legacy.has(slug.replace(/^zh-Han[st]\//, '')))
    failures.push(`navigation: unlisted page ${slug}`)
for (const [from, to] of redirects)
  if (!from.includes(':slug*')) await checkTarget(`redirect ${from}`, to)
if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
} else
  console.log(
    `Checked ${pages.length} pages: ${compiled} MDX files compile; navigation and local targets resolve.`,
  )
