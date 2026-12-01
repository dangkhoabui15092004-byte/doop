import zlib from 'node:zlib'
import type { Request, Response, NextFunction } from 'express'

/**
 * Lightweight HTTP response compression (Brotli + Gzip) using Node's built-in
 * zlib — reduces upload bandwidth from self-hosted machines through tunnels
 * (e.g. Cloudflare Tunnel) for JS/CSS/HTML/JSON/SVG/WASM payloads.
 *
 * Skips SSE (`text/event-stream`), already-compressed formats (images, fonts,
 * archives), small responses (< 1 KB), and responses marked `no-transform`.
 */

const MIN_BYTES = 1024

const COMPRESSIBLE =
  /^(?:text\/(?!event-stream\b)|application\/(?:json|javascript|ecmascript|wasm|xml|xhtml\+xml)|image\/svg\+xml)|\+(?:json|xml)\b/i

function pickEncoding(header: string | undefined): 'br' | 'gzip' | null {
  if (!header) return null
  if (/\bbr\b/i.test(header)) return 'br'
  if (/\bgzip\b/i.test(header)) return 'gzip'
  return null
}

function isCompressible(res: Response): boolean {
  if (res.headersSent) return false
  if (res.statusCode < 200 || res.statusCode === 204 || res.statusCode === 304) return false
  if (res.getHeader('Content-Encoding')) return false
  const cc = String(res.getHeader('Cache-Control') ?? '')
  if (/\bno-transform\b/i.test(cc)) return false
  const ct = String(res.getHeader('Content-Type') ?? '')
  if (!COMPRESSIBLE.test(ct)) return false
  const cl = Number(res.getHeader('Content-Length'))
  if (Number.isFinite(cl) && cl > 0 && cl < MIN_BYTES) return false
  return true
}

export function compressResponses(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'HEAD') return next()
  const encoding = pickEncoding(req.headers['accept-encoding'])
  if (!encoding) return next()

  const origWrite = res.write.bind(res)
  const origEnd = res.end.bind(res)

  let stream: zlib.BrotliCompress | zlib.Gzip | null = null
  let decided = false

  function decide(): zlib.BrotliCompress | zlib.Gzip | null {
    if (decided) return stream
    decided = true
    if (!isCompressible(res)) return null

    res.vary('Accept-Encoding')
    res.setHeader('Content-Encoding', encoding!)
    res.removeHeader('Content-Length')

    const compressor =
      encoding === 'br'
        ? zlib.createBrotliCompress({
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
          })
        : zlib.createGzip({ level: 6 })

    let waitingResDrain = false
    compressor.on('data', (chunk: Buffer) => {
      if (!origWrite(chunk)) {
        waitingResDrain = true
        compressor.pause()
      }
    })
    compressor.on('drain', () => {
      res.emit('drain')
    })
    compressor.on('end', () => {
      origEnd()
    })
    compressor.on('error', () => {
      origEnd()
    })
    res.on('drain', () => {
      if (waitingResDrain) {
        waitingResDrain = false
        compressor.resume()
      }
    })
    res.on('close', () => {
      if (!compressor.destroyed) compressor.destroy()
    })

    stream = compressor
    return stream
  }

  res.write = ((
    chunk: unknown,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ) => {
    const comp = decide()
    if (!comp) {
      if (typeof encodingOrCb === 'function') return origWrite(chunk, encodingOrCb)
      return encodingOrCb ? origWrite(chunk, encodingOrCb, cb) : origWrite(chunk)
    }
    if (typeof encodingOrCb === 'function') return comp.write(chunk, encodingOrCb)
    return encodingOrCb ? comp.write(chunk, encodingOrCb, cb) : comp.write(chunk)
  }) as Response['write']

  res.end = ((chunk?: unknown, encodingOrCb?: BufferEncoding | (() => void), cb?: () => void) => {
    if (!decided && chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
      const byteLen = Buffer.isBuffer(chunk)
        ? chunk.length
        : typeof chunk === 'string'
          ? Buffer.byteLength(chunk, typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8')
          : MIN_BYTES
      if (byteLen < MIN_BYTES) {
        decided = true
        if (typeof encodingOrCb === 'function') return origEnd(chunk, encodingOrCb)
        return encodingOrCb ? origEnd(chunk, encodingOrCb, cb) : origEnd(chunk)
      }
    }

    const comp = decide()
    if (!comp) {
      if (typeof chunk === 'function') return origEnd(chunk)
      if (typeof encodingOrCb === 'function') return origEnd(chunk, encodingOrCb)
      return encodingOrCb ? origEnd(chunk, encodingOrCb, cb) : origEnd(chunk)
    }
    if (typeof chunk === 'function') {
      comp.end(chunk)
    } else if (typeof encodingOrCb === 'function') {
      comp.end(chunk, encodingOrCb)
    } else if (encodingOrCb) {
      comp.end(chunk, encodingOrCb, cb)
    } else if (chunk !== undefined) {
      comp.end(chunk)
    } else {
      comp.end()
    }
    return res
  }) as Response['end']

  next()
}
