import { createNodeMotion, type NodeDraw, type createReceiptGate } from './controller'
import { face } from './face.mjs'

const ns = 'http://www.w3.org/2000/svg'
const map = 'translate(60 60) scale(.11) translate(-627 -627)'
const mounted = new WeakSet<SVGSVGElement>()

// Deliberately limited to the three shapes and value formats emitted by face.mjs.
// No HTML parser, external markup, style, URL, href, handler or free-form attribute.
function allowed(key: string, value: string) {
  switch (key) {
    case 'd': return /^M[MLCHQZhav0-9. ,\-]+$/.test(value)
    case 'transform': return /^translate\([-0-9.]+ [-0-9.]+\) scale\([0-9.]+\) translate\([-0-9.]+ [-0-9.]+\)$/.test(value)
    case 'stroke': return value === '#F7F8FB'
    case 'fill': return value === 'none' || value === '#F7F8FB'
    case 'stroke-linecap':
    case 'stroke-linejoin': return value === 'round'
    case 'stroke-width':
    case 'cx':
    case 'cy':
    case 'r': return /^\d+(\.\d+)?$/.test(value)
    default: return false
  }
}

function shapes(doc: Document, source: string) {
  const root = doc.createDocumentFragment()
  const stack: (DocumentFragment | SVGElement)[] = [root]
  const tags = /<(?:(\/g)|(g|path|circle)((?: [a-z-]+="[^"<>]*")*)(\/?))>/gy
  let i = 0
  while (i < source.length) {
    const tag = tags.exec(source)
    if (!tag) return null
    i = tags.lastIndex
    if (tag[1]) {
      if (stack.length === 1) return null
      stack.pop()
      continue
    }
    const name = tag[2]
    if ((name === 'g') === Boolean(tag[4])) return null
    const node = doc.createElementNS(ns, name)
    for (const [, key, value] of tag[3].matchAll(/ ([a-z-]+)="([^"]*)"/g)) {
      if (!allowed(key, value)) return null
      node.setAttribute(key, value)
    }
    stack[stack.length - 1].appendChild(node)
    if (name === 'g') stack.push(node)
  }
  return stack.length === 1 && root.childElementCount ? root : null
}

/** Mount only the local, undecorated READY display SVG. Null leaves a static fallback. */
export function mountNode(svg: SVGSVGElement, gate: ReturnType<typeof createReceiptGate>) {
  const box = svg.viewBox.baseVal
  const head = svg.querySelector<SVGGElement>('g[data-part="head"]')
  const optics = head?.querySelector<SVGGElement>('g[data-part="optics"]')
  if (!head || !optics || mounted.has(svg) || !svg.isConnected || head.hasAttribute('transform') ||
      box.x || box.y || box.width !== 120 || box.height !== 120) return null

  const display = optics.getAttribute('display')
  const layer = svg.ownerDocument.createElementNS(ns, 'g')
  layer.setAttribute('transform', map)
  layer.setAttribute('aria-hidden', 'true')
  head.appendChild(layer)
  mounted.add(svg)

  function neutral() {
    if (svg.dataset.nodeState !== 'READY') svg.dataset.nodeState = 'READY'
    layer.replaceChildren()
    head!.removeAttribute('transform')
    if (display === null) optics!.removeAttribute('display')
    else optics!.setAttribute('display', display)
  }

  const draw: NodeDraw = (state, progress) => {
    if (state === 'READY' || !progress ||
        (progress >= 1 && (state === 'CONFIRMED' || state === 'PROCESSING'))) return neutral()
    try {
      const { roll, lift, features } = face(state, progress)
      const parts = shapes(svg.ownerDocument, features)
      if (!parts || !Number.isFinite(roll) || !Number.isFinite(lift)) return neutral()
      layer.replaceChildren(parts)
      optics.setAttribute('display', 'none')
      if (svg.dataset.nodeState !== state) svg.dataset.nodeState = state
      head.setAttribute('transform', 'translate(0 ' + lift * .11 + ') rotate(' + roll + ' 60 60)')
    } catch {
      neutral()
    }
  }

  const motion = createNodeMotion(svg, gate, draw)
  let removed = false
  return {
    ...motion,
    dispose() {
      if (removed) return
      removed = true
      motion.dispose()
      layer.remove()
      mounted.delete(svg)
    },
  }
}
