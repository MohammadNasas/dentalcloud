import { isPreviousTreatment } from './treatmentStatus.js'

// Amounts use three decimal places, matching the existing patient ledger (JOD).
export const roundMoney = value => Math.round((Number(value) || 0) * 1000) / 1000
const fee = record => isPreviousTreatment(record) ? 0 : Math.max(0, Number.isFinite(Number(record.price)) ? Number(record.price) : 0)

// Freeze a discount against the treatments approved today. Later visits keep their
// full price; deleting a treatment never transfers its discount to another visit.
export function approveDiscount(records, { mode, value, currency, reason = '', doctorId, now = new Date().toISOString() }) {
  value = Number(value)
  const eligible = records.filter(r => r.kind === 'treatment' && fee(r) > 0)
  const grossUnits = eligible.reduce((sum, r) => sum + Math.round(fee(r) * 1000), 0)
  if (!['amount', 'percent'].includes(mode) || !Number.isFinite(value) || value < 0
    || (mode === 'percent' && value > 100) || (mode === 'amount' && value * 1000 > grossUnits)) throw new Error('Invalid discount')
  const totalUnits = mode === 'percent' ? Math.round(grossUnits * value / 100) : Math.round(value * 1000)
  if (totalUnits === 0) return null
  if (!grossUnits || !currency) throw new Error('No treatments')
  const parts = eligible.map(r => {
    const exact = Math.round(fee(r) * 1000) * totalUnits / grossUnits
    return { id: r.id, units: Math.floor(exact), remainder: exact % 1 }
  })
  let leftover = totalUnits - parts.reduce((s, p) => s + p.units, 0)
  for (const part of [...parts].sort((a, b) => b.remainder - a.remainder || String(a.id).localeCompare(String(b.id)))) {
    if (leftover-- > 0) part.units++
  }
  return { version: 1, mode, value, currency, reason: reason.trim().slice(0, 500), approvedBy: doctorId,
    approvedAt: now, gross: grossUnits / 1000, amount: totalUnits / 1000,
    allocations: Object.fromEntries(parts.map(p => [p.id, p.units / 1000])) }
}

export function recordDiscount(patient, record, currency) {
  const discount = patient?.administrationDiscount
  if (discount?.version !== 1 || discount.currency !== currency || record.kind !== 'treatment') return 0
  const amount = Number(discount.allocations?.[record.id])
  return Number.isFinite(amount) ? roundMoney(Math.min(fee(record), Math.max(0, amount))) : 0
}

export function treatmentTotals(patient, records, currency) {
  const grossFees = roundMoney(records.reduce((s, r) => s + fee(r), 0))
  const discount = roundMoney(records.reduce((s, r) => s + recordDiscount(patient, r, currency), 0))
  return { grossFees, discount, fees: roundMoney(grossFees - discount) }
}
