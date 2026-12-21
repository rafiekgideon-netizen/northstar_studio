import { row, type Session } from '@/session/model'
import type { DateKey, MonthKey } from '@/types/planner'
import { incomeSources } from './model'

const starter = [
  ['fixedEssentials', 'Bond or rent'],
  ['fixedEssentials', 'Utilities'],
  ['fixedEssentials', 'School and children'],
  ['fixedEssentials', 'Transport'],
  ['fixedEssentials', 'Insurance'],
  ['debtSavings', 'Required debt payments'],
  ['debtSavings', 'Extra repayments'],
  ['debtSavings', 'Emergency reserve'],
  ['debtSavings', 'Savings goals'],
  ['variable', 'Groceries'],
  ['variable', 'Fuel'],
  ['variable', 'Family outings'],
  ['variable', 'Personal spending'],
] as const

export function seedBudget(s: Session) {
  const d = s.data
  const base = (id: string) => row(s, s.ownerId + ':' + id)
  const category = (n: number) => s.ownerId + ':category:' + n
  d.budgetCategories.push(
    ...starter.map(([group, label], i) => ({ ...row(s, category(i)), group, label, archived: false })),
  )
  for (let n = 1; n <= 12; n++) {
    const month = ('2027-' + String(n).padStart(2, '0')) as MonthKey
    const sample = s.demo && month === '2027-05'
    d.budgetMonths.push({
      ...base('month:' + month),
      month,
      openingCashCents: null,
      earmarkedCents: 0,
      drawEnabled: false,
      essentialsReviewed: sample,
    })
    d.runwayScenarios.push({
      ...base('runway:' + month),
      month,
      label: 'Salary change',
      draw: { mode: 'exclude' },
    })
    for (const source of incomeSources) {
      const salary = sample && source !== 'laisDraw'
      d.incomePlans.push({
        ...base(month + ':' + source),
        month,
        source,
        expectedCents: salary ? (source === 'ownerSalary' ? 1820000 : 1000000) : null,
        recurringConfirmed: salary,
        nominalDay: salary ? (source === 'ownerSalary' ? 25 : 31) : null,
        overrideDate: null,
        minuteOfDay: null,
      })
    }
  }
  if (!s.demo) return
  const month = '2027-05'
  // The anonymous fixture has R18 000 essential costs incl. required debt.
  // R40 unspent in the first fuel portion carries into the week of 3 May.
  const allocate = (i: number, rands: number, essential = rands) => {
    d.allocations.push({
      ...base('allocation:' + i),
      month,
      categoryId: category(i),
      amountCents: rands * 100,
      essentialCents: essential * 100,
      rollover: i === 10,
      rolloverOverrides: {},
    })
  }
  allocate(0, 8500)
  allocate(1, 1750)
  allocate(4, 1300)
  allocate(5, 1350)
  allocate(7, 2000, 0)
  allocate(9, 3100)
  allocate(10, 2480, 2000)
  allocate(11, 1860, 0)
  allocate(12, 1240, 0)
  const spend = (i: number, date: DateKey, rands: number, merchant: string) => {
    d.expenses.push({
      ...base('example:' + date),
      date,
      amountCents: rands * 100,
      categoryId: category(i),
      merchant,
      note: null,
      billId: null,
    })
  }
  spend(10, '2027-05-01', 120, 'Fuel stop')
  spend(10, '2027-05-03', 320, 'Station forecourt')
  spend(11, '2027-05-04', 260, 'Family outing')
  spend(12, '2027-05-05', 180, 'Coffee shop')
  d.bills.push({
    ...base('insurance'),
    month,
    categoryId: category(4),
    label: 'Insurance',
    amountCents: 130000,
    dueDate: '2027-05-07',
    ruleId: null,
    minuteOfDay: null,
    overridden: false,
  })
  d.reserveSnapshots.push({ ...base('opening-reserve'), date: '2027-05-01', amountCents: 3000000 })
}
