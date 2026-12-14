// Keep in sync with dentalcloud_private.file_number_key. Preserve prefixes and leading zeros.
export function fileNumberKey(value) {
  return String(value ?? '').trim().toLowerCase()
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
}

export function duplicateFileNumbers(patients) {
  const seen = new Set(), duplicates = new Set()
  for (const patient of patients) {
    const key = fileNumberKey(patient.fileNo)
    if (key && seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  return duplicates
}

export function numberLocalPatient(db, patient) {
  const rows = db.patients.filter(p => p.clinicId === patient.clinicId)
  const previous = rows.find(p => p.id === patient.id)
  const fileNo = String(patient.fileNo ?? '').trim() || previous?.fileNo
  if (fileNo) {
    const key = fileNumberKey(fileNo)
    if (key !== fileNumberKey(previous?.fileNo) && rows.some(p => fileNumberKey(p.fileNo) === key))
      throw new Error('patient_file_number_taken')
    return { ...patient, fileNo }
  }
  const used = new Set(rows.map(p => fileNumberKey(p.fileNo)))
  db.patientCounters ??= {}
  let last = db.patientCounters[patient.clinicId] || 1000
  if (last === 1000) for (const key of used) {
    if (/^[1-9][0-9]{3,7}$/.test(key)) last = Math.max(last, Number(key))
  }
  do { last++ } while (used.has(String(last)))
  db.patientCounters[patient.clinicId] = last
  return { ...patient, fileNo: String(last) }
}
