// Previous care is clinical history, never a charge by this clinic.
export const isPreviousTreatment = record => record.kind === 'treatment' && record.status === 'previous'

export function normalizeTreatmentRecord(record) {
  return isPreviousTreatment(record) ? { ...record, price: 0 } : record
}

export function matchesChartView(record, view) {
  if (view === 'condition') return record.kind === 'condition'
  const status = view === 'plan' ? 'planned' : view
  return ['planned', 'done', 'previous'].includes(status)
    && record.kind === 'treatment' && record.status === status
}

export function treatmentProgress(records) {
  const current = records.filter(r => r.kind === 'treatment' && !isPreviousTreatment(r))
  return { total: current.length, done: current.filter(r => r.status === 'done').length }
}
