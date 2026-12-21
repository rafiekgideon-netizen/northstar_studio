import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import type { NodeMotionEvent } from '../src/features/copilot/node/controller'
import type { mountNode } from '../src/features/copilot/node/renderer'

type Mounted = NonNullable<ReturnType<typeof mountNode>>
declare const nodeTest: {
  install: () => Mounted | null
  motion: Mounted
  send: ReturnType<Mounted['begin']>
}

// Exercise the shipped SVG renderer in a blank document. No app state or test hook enters the PWA.
test('NODE renderer · geometry, transient landings, static fallback and disposal', async ({ page }) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { createReceiptGate } from './src/features/copilot/node/controller'
        import { mountNode } from './src/features/copilot/node/renderer'
        const gate = createReceiptGate()
        const install = () => mountNode(document.querySelector('svg'), gate)
        const motion = install()
        window.nodeTest = { install, motion, send: motion.begin() }
      `,
    },
    bundle: true,
    write: false,
  })
  await page.clock.install({ time: new Date('2027-05-05T14:55:00Z') })
  await page.clock.pauseAt(new Date('2027-05-05T14:55:02Z'))
  await page.setContent(`
    <svg width="56" height="56" viewBox="0 0 120 120" aria-hidden="true" focusable="false">
      <g data-part="head"><g data-part="optics"><rect width="8" height="18"/></g></g>
    </svg>`)
  const head = page.locator('[data-part=head]')
  const optics = head.locator('[data-part=optics]')
  const original = await head.innerHTML()
  await page.addScriptTag({ content: outputFiles[0].text })
  expect(await page.evaluate(() => nodeTest.install() === null)).toBe(true)
  const layer = head.locator('> g[aria-hidden=true]')
  async function neutral() {
    expect(await head.getAttribute('transform')).toBeNull()
    expect(await optics.getAttribute('display')).toBeNull()
    expect(await layer.locator('path, circle').count()).toBe(0)
  }
  async function pose(event: NodeMotionEvent, ms: number, shapes: number) {
    await page.evaluate((e) => nodeTest.send(e), event)
    await page.clock.runFor(ms)
    expect(await optics.getAttribute('display'), event.state).toBe('none')
    expect(await layer.locator('path, circle').count(), event.state).toBe(shapes)
    expect(await layer.locator('script, image, use, [href]').count()).toBe(0)
  }
  await neutral()
  await pose({ state: 'INPUT' }, 350, 5)
  await pose({ state: 'PROCESSING' }, 350, 4)
  await page.clock.runFor(300)
  await neutral()
  await pose({ state: 'CLARIFY' }, 470, 4)
  expect(await head.getAttribute('transform')).toContain('rotate(-8 60 60)')
  await pose({ state: 'SUGGEST', optionBelow: true }, 510, 4)
  await pose({ state: 'ERROR' }, 450, 5)
  await pose({ state: 'REVIEW', operationId: 'local' }, 310, 2)
  expect(await head.getAttribute('transform')).toBe('translate(0 0) rotate(0 60 60)')
  await pose({
    state: 'CONFIRMED', receipt: { opId: 'local', status: 'committed', feedback: 'neutral' },
  }, 270, 3)
  expect(await head.getAttribute('transform')).toMatch(/^translate\(0 -[\d.]+\) rotate\(0 60 60\)$/)
  await page.clock.runFor(300)
  await neutral()
  // Simulate failure while drawing, after a previous expression has hidden the native eyes.
  await pose({ state: 'INPUT' }, 350, 5)
  await page.evaluate(() => {
    nodeTest.motion.setStill(true)
    const original = document.createElementNS
    try {
      document.createElementNS = () => { throw new Error('Synthetic SVG failure') }
      nodeTest.send({ state: 'ERROR' })
    } finally {
      document.createElementNS = original
    }
  })
  await neutral()
  await page.evaluate(() => nodeTest.motion.dispose())
  expect(await head.innerHTML()).toBe(original)
  expect(await page.evaluate(() => {
    const svg = document.querySelector('svg')!
    svg.setAttribute('viewBox', '0 0 24 24')
    return nodeTest.install() === null
  })).toBe(true)
  expect(await head.innerHTML()).toBe(original)
})
