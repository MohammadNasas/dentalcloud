import { getTooth } from './teeth.js'
import { normalizeTreatmentRecord } from './treatmentStatus.js'

// Freeze one record per tooth before the first write. Retries keep the same IDs,
// including when a server saved a record but its acknowledgement was lost.
export function createMultiToothTreatment(toothIds, details, genId) {
  details = normalizeTreatmentRecord(details)
  const ids = [...new Set(toothIds)].sort()
  if (!ids.length || ids.length > 32 || details.kind !== 'treatment'
    || !Number.isFinite(details.price) || details.price < 0
    || ids.some(id => getTooth(id)?.dentition !== details.dentition)) throw Error('invalid_treatment_batch')
  return ids.map(toothId => ({ ...structuredClone(details), id: genId(), toothId }))
}

export function createMultiTreatmentPlan(toothIds, treatments, common, genId) {
  if (!treatments.length) throw Error('invalid_treatment_batch')
  return treatments.flatMap(treatment => {
    const { key, ...details } = treatment
    return createMultiToothTreatment(toothIds, { ...details, ...common, kind: 'treatment', price: Number(details.price) }, genId)
  })
}

export async function saveMultiToothTreatment({ records, completed = [], save, isCurrent = () => true, checkpoint = async () => {} }) {
  const done = new Set(completed)
  for (const record of records) {
    if (!isCurrent()) return { complete: false, completed: [...done] }
    if (done.has(record.id)) continue
    let result
    try { result = await save(record) } catch { return { complete: false, completed: [...done] } }
    if (!result || result.id !== record.id) return { complete: false, completed: [...done] }
    done.add(record.id)
    if (!isCurrent()) return { complete: false, completed: [...done] }
    await checkpoint([...done])
  }
  return { complete: true, completed: [...done] }
}
