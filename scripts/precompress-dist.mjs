import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

/**
 * Pre-compresses built static bundles in dist/assets with Brotli level 11
 * (maximum compression, zero quality loss, zero runtime CPU cost on the host).
 */

const ASSETS_DIR = path.join(process.cwd(), 'dist', 'assets')
const EXTS = new Set(['.js', '.css', '.wasm', '.svg', '.json'])
const MIN_BYTES = 1024

if (!fs.existsSync(ASSETS_DIR)) {
  console.log('[precompress] dist/assets not found, skipping')
  process.exit(0)
}

let files = 0
let rawTotal = 0
let brTotal = 0

for (const name of fs.readdirSync(ASSETS_DIR)) {
  const ext = path.extname(name).toLowerCase()
  if (!EXTS.has(ext) || name.endsWith('.map')) continue
  const full = path.join(ASSETS_DIR, name)
  const stat = fs.statSync(full)
  if (!stat.isFile() || stat.size < MIN_BYTES) continue

  const raw = fs.readFileSync(full)
  const br = zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  })

  if (br.length < raw.length) {
    fs.writeFileSync(`${full}.br`, br)
    files++
    rawTotal += raw.length
    brTotal += br.length
  }
}

const pct = rawTotal ? (((rawTotal - brTotal) / rawTotal) * 100).toFixed(1) : '0.0'
console.log(
  `[precompress] ${files} file(s): ${(rawTotal / 1024 / 1024).toFixed(2)} MB -> ${(brTotal / 1024 / 1024).toFixed(2)} MB (-${pct}% Brotli-11)`,
)
