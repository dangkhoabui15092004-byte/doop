import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

/**
 * On-demand AVIF / WebP content-negotiated cache for existing PNG/JPEG assets
 * served at /a/:id.:ext. Keeps original files untouched, converts once per
 * (assetId, format) with in-flight deduplication, and caches on disk under
 * ./data/assets/.cache so repeat requests cost zero CPU.
 */

const CACHE_DIR = path.join(process.cwd(), 'data', 'assets', '.cache')
const inFlight = new Map<string, Promise<Buffer | null>>()

type TargetFormat = 'avif' | 'webp'

const FORMAT_MIME: Record<TargetFormat, string> = {
  avif: 'image/avif',
  webp: 'image/webp',
}

export function pickImageFormat(acceptHeader: string | undefined, sourceMime: string): TargetFormat | null {
  if (sourceMime !== 'image/png' && sourceMime !== 'image/jpeg') return null
  if (!acceptHeader) return null
  if (/\bimage\/avif\b/i.test(acceptHeader)) return 'avif'
  if (/\bimage\/webp\b/i.test(acceptHeader)) return 'webp'
  return null
}

async function convertAndCache(
  id: string,
  sourceBuf: Buffer,
  sourceMime: string,
  format: TargetFormat,
): Promise<Buffer | null> {
  const cachePath = path.join(CACHE_DIR, `${id}.${format}`)
  try {
    return await fs.readFile(cachePath)
  } catch {
    /* cache miss */
  }

  try {
    const img = sharp(sourceBuf, { failOn: 'none', limitInputPixels: 40_000_000 }).rotate()
    const out =
      format === 'avif'
        ? await img.avif({ quality: 75, effort: 4 }).toBuffer()
        : sourceMime === 'image/png'
          ? await img.webp({ nearLossless: true, quality: 85 }).toBuffer()
          : await img.webp({ quality: 85 }).toBuffer()

    if (out.length === 0 || out.length >= sourceBuf.length) return null
    await fs.mkdir(CACHE_DIR, { recursive: true })
    await fs.writeFile(cachePath, out).catch(() => {})
    return out
  } catch {
    return null
  }
}

export async function negotiateAsset(
  id: string,
  sourceBuf: Buffer,
  sourceMime: string,
  acceptHeader: string | undefined,
): Promise<{ buf: Buffer; mime: string; varied: boolean }> {
  const format = pickImageFormat(acceptHeader, sourceMime)
  if (!format) return { buf: sourceBuf, mime: sourceMime, varied: false }

  const key = `${id}.${format}`
  let pending = inFlight.get(key)
  if (!pending) {
    pending = convertAndCache(id, sourceBuf, sourceMime, format).finally(() => {
      inFlight.delete(key)
    })
    inFlight.set(key, pending)
  }

  const converted = await pending
  if (!converted) return { buf: sourceBuf, mime: sourceMime, varied: true }
  return { buf: converted, mime: FORMAT_MIME[format], varied: true }
}
