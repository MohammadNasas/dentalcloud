// Upload first, persist patient metadata second, acknowledge the local queue last.
// A deterministic ID makes every retry reuse the same original object.
export async function importXrayImage({ bridge, session, item, patientId, clinicId, saveImage, updatePatient, isCurrent }) {
  const check = () => { if (!isCurrent()) throw Error('scope_changed') }
  const result = value => { if (value?.error) throw Error(value.error); return value }
  check()
  result(await bridge.claim(session, item.id, patientId))
  check()
  const image = result(await bridge.read(session, item.id, patientId))
  check()
  const id = `xray_${item.id}`
  const storagePath = await saveImage(id, image.dataUrl, { clinicId, patientId })
  check()
  const photo = { id, category: 'xray', caption: image.name, date: item.receivedAt,
    source: 'xray-export', sourceHash: item.id, originalName: image.name, ...(storagePath ? { storagePath } : {}) }
  const saved = await updatePatient(patientId, latest => {
    check()
    const photos = latest.photos || []
    // Resave on retry even when the optimistic local draft already contains it.
    return { photos: photos.some(p => p.id === id || p.sourceHash === item.id) ? photos : [...photos, photo] }
  })
  if (!saved?.photos?.some(p => p.id === id || p.sourceHash === item.id)) throw Error('save_failed')
  check()
  result(await bridge.finish(session, item.id, patientId))
  return photo
}
