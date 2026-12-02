import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeTreatmentRecord, matchesChartView, treatmentProgress } from '../src/lib/treatmentStatus.js'
import { approveDiscount, recordDiscount, treatmentTotals } from '../src/lib/treatmentBilling.js'
import { patientBalance } from '../src/lib/patientImport.js'
import { createMultiTreatmentPlan, saveMultiToothTreatment } from '../src/lib/multiToothTreatment.js'

const bridge = { id: 'old-bridge', kind: 'treatment', itemKey: 'bridge', toothId: '16', status: 'previous', price: 800 }
const done = { id: 'filling', kind: 'treatment', itemKey: 'composite', toothId: '16', status: 'done', price: 100 }
const planned = { id: 'crown', kind: 'treatment', itemKey: 'crown', toothId: '16', status: 'planned', price: 200 }

test('prior care is separate from planned/completed chart views and clinic progress', () => {
  const records = [bridge, done, planned, { kind: 'condition', status: 'done', itemKey: 'caries' }]
  assert.deepEqual(records.filter(r => matchesChartView(r, 'previous')), [bridge])
  assert.deepEqual(records.filter(r => matchesChartView(r, 'plan')), [planned])
  assert.deepEqual(records.filter(r => matchesChartView(r, 'done')), [done])
  assert.equal(records.filter(r => matchesChartView(r, 'condition')).length, 1)
  assert.deepEqual(treatmentProgress(records), { total: 2, done: 1 })
  assert.deepEqual(treatmentProgress([bridge]), { total: 0, done: 0 })
})

test('previous treatment never creates debt or receives discounts even with a stale nonzero price', () => {
  const records = [bridge, done, planned]
  const administrationDiscount = approveDiscount(records, { mode: 'percent', value: 10, currency: 'JOD' })
  assert.deepEqual(administrationDiscount.allocations, { filling: 10, crown: 20 })
  const patient = { administrationDiscount }
  assert.deepEqual(treatmentTotals(patient, records, 'JOD'), { grossFees: 300, discount: 30, fees: 270 })
  const balance = patientBalance(patient, records, [{ amount: 50 }], 'JOD')
  assert.equal(balance.paid, 50)
  assert.equal(balance.debt, 220)
  assert.equal(recordDiscount({ administrationDiscount: { ...administrationDiscount, allocations: { 'old-bridge': 80 } } }, bridge, 'JOD'), 0)
  assert.equal(treatmentTotals({}, [bridge], 'JOD').fees, 0)
  assert.throws(() => approveDiscount([bridge], { mode: 'amount', value: 1, currency: 'JOD' }))
})

test('changing a charged treatment to prior care removes its fee and discount without redistributing or changing payments', () => {
  const patient = { administrationDiscount: approveDiscount([done, planned], { mode: 'amount', value: 60, currency: 'JOD' }) }
  const previous = normalizeTreatmentRecord({ ...done, status: 'previous' })
  assert.equal(previous.price, 0)
  assert.equal(done.price, 100)
  const records = [previous, planned]
  assert.deepEqual(treatmentTotals(patient, records, 'JOD'), { grossFees: 200, discount: 40, fees: 160 })
  assert.equal(patientBalance(patient, records, [{ amount: 50 }], 'JOD').debt, 110)
  assert.equal(normalizeTreatmentRecord({ ...previous, status: 'planned' }).price, 0)
})

test('multi-tooth prior care saves every treatment with zero cost and can resume without duplicates', async () => {
  let id = 0
  const batch = createMultiTreatmentPlan(['16', '17'], [
    { key: 'bridge', itemKey: 'bridge', price: 800, surfaces: [] },
    { key: 'composite', itemKey: 'composite', price: 100, surfaces: ['mesial'] },
  ], { dentition: 'permanent', patientId: 'patient', status: 'previous' }, () => String(++id))
  assert.equal(batch.length, 4)
  assert.ok(batch.every(r => r.status === 'previous' && r.price === 0))
  const saved = []
  const first = await saveMultiToothTreatment({ records: batch, save: async r => {
    if (saved.length === 2) return null
    saved.push(r); return r
  } })
  assert.equal(first.complete, false)
  const retry = await saveMultiToothTreatment({ records: batch, completed: first.completed, save: async r => { saved.push(r); return r } })
  assert.equal(retry.complete, true)
  assert.equal(new Set(saved.map(r => r.id)).size, 4)
  assert.equal(treatmentTotals({}, saved, 'JOD').fees, 0)
})
