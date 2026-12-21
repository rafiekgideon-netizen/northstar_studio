/** Verify the signed-off raster exports without rasterising the vector a second time. */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

const icons = new URL('../public/icons/', import.meta.url)
const read = (name) => readFileSync(new URL(name, icons))

// The supplied PNG masters are 8-bit, non-interlaced RGBA. Reconstruct their rows
// so the safety check measures the rendered contour, including antialiasing.
function pixels(png, size) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), size)
  assert.equal(png.readUInt32BE(20), size)
  assert.deepEqual([...png.subarray(24, 29)], [8, 6, 0, 0, 0])
  const chunks = []
  for (let p = 8; p < png.length;) {
    const length = png.readUInt32BE(p)
    if (png.toString('ascii', p + 4, p + 8) === 'IDAT') chunks.push(png.subarray(p + 8, p + 8 + length))
    p += length + 12
  }
  const raw = inflateSync(Buffer.concat(chunks))
  const width = 4 * size
  const out = Buffer.alloc(width * size)
  assert.equal(raw.length, (width + 1) * size)
  let offset = 0
  for (let y = 0; y < size; y++) {
    const method = raw[offset++]
    assert.ok(method <= 4)
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const left = x < 4 ? 0 : out[i - 4]
      const above = y === 0 ? 0 : out[i - width]
      const corner = x < 4 || y === 0 ? 0 : out[i - width - 4]
      const p = left + above - corner
      const dl = Math.abs(p - left)
      const da = Math.abs(p - above)
      const dc = Math.abs(p - corner)
      const paeth = dl <= da && dl <= dc ? left : da <= dc ? above : corner
      out[i] = raw[offset++] + [0, left, above, (left + above) >> 1, paeth][method]
    }
  }
  return out
}

for (const purpose of ['any', 'maskable', 'monochrome']) {
  for (const side of [192, 512]) {
    const data = pixels(read(`${purpose}-${side}.png`), side)
    let radius = 0
    let area = 0
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3]
      const x = ((i / 4) % side) + 0.5
      const y = Math.floor(i / 4 / side) + 0.5
      if (purpose === 'maskable') assert.equal(alpha, 255, 'Opaque edge-to-edge mask required')
      if (purpose === 'monochrome' && alpha > 0) assert.equal(data.readUIntBE(i, 3), 0xffffff)
      if (purpose === 'monochrome' ? alpha > 0 : data[i] > (purpose === 'any' ? 120 : 5) && alpha > 0) {
        area++
        radius = Math.max(radius, Math.hypot(x / side - 0.5, y / side - 0.5))
      }
    }
    assert.ok(area > side * side * 0.09 && area < side * side * 0.4)
    if (purpose !== 'any') assert.ok(radius <= 0.33, `${purpose} ${side} exceeds the 66% circle at ${radius}`)
    console.log(`${purpose} ${side} × ${side} · focal diameter ${(200 * radius).toFixed(2)}%`)
  }
}

const sizes = [16, 32, 48]
const header = Buffer.alloc(6 + sizes.length * 16)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let next = header.length
const images = sizes.map((size, i) => {
  const png = read(`favicon-${size}.png`)
  pixels(png, size)
  const start = 6 + i * 16
  header[start] = size
  header[start + 1] = size
  header.writeUInt16LE(1, start + 4)
  header.writeUInt16LE(32, start + 6)
  header.writeUInt32LE(png.length, start + 8)
  header.writeUInt32LE(next, start + 12)
  next += png.length
  return png
})
writeFileSync(new URL('favicon.ico', icons), Buffer.concat([header, ...images]))
writeFileSync(new URL('badge.png', icons), read('monochrome-96.png'))
console.log('Packaged favicon at 16/32/48 and monochrome badge at 96')
