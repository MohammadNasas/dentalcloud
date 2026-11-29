import test from 'node:test'
import assert from 'node:assert/strict'
import { approveDiscount, recordDiscount, treatmentTotals } from '../src/lib/treatmentBilling.js'
import { patientBalance } from '../src/lib/patientImport.js'

const records = [
  { id: 'root', toothId: '16', kind: 'treatment', price: 200, status: 'done', date: '2026-11-20' },
  { id: 'crown', toothId: '16', kind: 'treatment', price: 300, status: 'planned', date: '2026-12-20' },
  { id: 'diagnosis', toothId: '16', kind: 'condition', price: 0 },
]
const config = { mode: 'amount', value: 100, currency: 'JOD', doctorId: 'doctor', now: '2026-11-29' }
test('same-tooth treatments retain separate fees; approved discount changes debt, never received payments', () => {
  const administrationDiscount = approveDiscount(records, config)
  const patient = { administrationDiscount, openingBalance: { confirmed: true, currency: 'JOD', amount: 50 } }
  const result = patientBalance(patient, records, [{ amount: 125 }], 'JOD')
  assert.deepEqual([result.grossFees, result.discount, result.fees, result.paid, result.opening, result.debt], [500, 100, 400, 125, 50, 325])
  // Reports use each completed record's share, even with the crown planned for a later month.
  assert.equal(recordDiscount(patient, records[0], 'JOD'), 40)
  assert.equal(recordDiscount(patient, records[1], 'JOD'), 60)
  assert.equal(records.length, 3)
  assert.equal(patientBalance(patient, records, [{ amount: 500 }], 'JOD').raw, -50)
})
test('fixed and percentage approval exclude future treatments, deleted entries and previous currency', () => {
  const patient = { administrationDiscount: approveDiscount(records, { ...config, mode: 'percent', value: 20 }) }
  assert.equal(treatmentTotals(patient, [...records, { id: 'next', kind: 'treatment', price: 100 }], 'JOD').fees, 500)
  assert.equal(treatmentTotals(patient, records.slice(1), 'JOD').discount, 60)
  assert.equal(treatmentTotals(patient, records, 'USD').discount, 0)
  assert.equal(treatmentTotals({ administrationDiscount: null }, records, 'JOD').fees, 500)
  assert.equal(recordDiscount(patient, { ...records[0], price: 10 }, 'JOD'), 10)
})
test('discounts are bounded, removable and allocated exactly to the thousandth', () => {
  const tiny = ['a', 'b', 'c'].map(id => ({ id, kind: 'treatment', price: 0.001 }))
  const patient = { administrationDiscount: approveDiscount(tiny, { ...config, value: 0.002 }) }
  assert.equal(treatmentTotals(patient, tiny, 'JOD').discount, 0.002)
  assert.equal(treatmentTotals(patient, tiny, 'JOD').fees, 0.001)
  for (const value of [-1, NaN, Infinity, 501]) assert.throws(() => approveDiscount(records, { ...config, value }))
  assert.throws(() => approveDiscount(records, { ...config, mode: 'percent', value: 101 }))
  assert.throws(() => approveDiscount([], config))
  assert.equal(approveDiscount(records, { ...config, value: 0 }), null)
  const full = { administrationDiscount: approveDiscount(records, { ...config, mode: 'percent', value: 100 }) }
  assert.equal(treatmentTotals(full, records, 'JOD').fees, 0)
})
