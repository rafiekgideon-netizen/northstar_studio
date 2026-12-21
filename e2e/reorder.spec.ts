import { expect, test, type Page } from '@playwright/test'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const row = (p: Page, id: string) => p.locator('[data-layout-id="' + id + '"]')
const editIds = (p: Page) =>
  p.locator('[data-layout-id]').evaluateAll((items) => items.map((i) => i.getAttribute('data-layout-id')))
const dayIds = (p: Page) =>
  p.locator('[data-section]').evaluateAll((items) => items.map((i) => i.getAttribute('data-section')))

async function trySample(p: Page) {
  await p.goto('/')
  await button(p, 'Try sample day').click()
  await expect(p.locator('[data-section="score"]')).toContainText('12 500')
}

async function open(p: Page) {
  await button(p, 'Edit layout').click()
  await expect(p.locator('.arrange-list')).toBeVisible()
}

async function save(p: Page) {
  await button(p, 'Done').click()
  await expect(p.locator('.arrange-list')).toHaveCount(0)
}

async function slide(p: Page, from: string, to: string) {
  await row(p, from).locator('.arrange-grip').dragTo(row(p, to), { steps: 14 })
}

for(let attempt=1;attempt<=15;attempt++) {
  test('G05 Weekly funds destination, Done and Undo · '+attempt,async({page})=>{
    await trySample(page)
    const initial=await dayIds(page)
    expect(initial.slice(0,4)).toEqual(['score','funds','quick','actions'])
    await open(page)
    await slide(page,'funds','actions')
    const expected=['score','quick','actions','funds',...initial.slice(4)]
    expect(await editIds(page)).toEqual(expected)
    await save(page)
    expect(await dayIds(page)).toEqual(expected)
    await button(page,'Undo').click()
    await expect(page.locator('[data-section]').nth(1)).toHaveAttribute('data-section','funds')
    expect(await dayIds(page)).toEqual(initial)
  })
}
