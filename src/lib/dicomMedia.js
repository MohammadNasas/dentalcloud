import { isCloud, supabase } from './supabaseClient'
import { putImage, getImage, deleteImage } from './media'

const BUCKET = 'patient-dicom'
export const MAX_ASSET = 10 * 1024 * 1024
const SEGMENT = /^[a-zA-Z0-9_-]{1,100}$/
export async function sha256(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v=>v.toString(16).padStart(2,'0')).join('')
}
export function studyPrefix({ clinicId, patientId, id, snapshot }) {
  if (![clinicId,patientId].every(v=>SEGMENT.test(v || '')) || !/^dicom_[a-f0-9]{64}$/.test(id || '') || !/^[a-f0-9]{64}$/.test(snapshot || '')) throw Error('invalid_dicom_path')
  return `${clinicId}/${patientId}/${id}/${snapshot}/`
}
export function validateAsset(path, prefix) {
  if (typeof path !== 'string' || !path.startsWith(prefix) || !/^(?:manifest\.json|[a-f0-9-]{44}\/(?:chunk\d+\.bin|frame\d+\.png))$/.test(path.slice(prefix.length))) throw Error('invalid_dicom_path')
  return path
}
async function timeout(promise) {
  let timer
  try { return await Promise.race([promise,new Promise((_,reject)=>{ timer=setTimeout(()=>reject(Error('dicom_storage_unavailable')),60000) })]) }
  finally { clearTimeout(timer) }
}
export async function saveDicomAsset(path, blob, prefix) {
  validateAsset(path,prefix)
  if (!(blob instanceof Blob) || blob.size > MAX_ASSET) throw Error('dicom_too_large')
  if (!isCloud) { await putImage(`dicom:${path}`,blob); return }
  const { error } = await timeout(supabase.storage.from(BUCKET).upload(path,blob,{contentType:blob.type,upsert:true}))
  if (error) throw Error('dicom_storage_unavailable')
}
export async function loadDicomAsset(path,prefix) {
  validateAsset(path,prefix)
  let blob
  if (isCloud) {
    const result = await timeout(supabase.storage.from(BUCKET).download(path))
    if (result.error) throw Error('dicom_storage_unavailable')
    blob=result.data
  } else blob=await getImage(`dicom:${path}`)
  if (!(blob instanceof Blob) || blob.size > MAX_ASSET) throw Error('file_unavailable')
  return blob
}
export async function hasDicomAsset(path,hash,prefix) {
  try { return await sha256(await (await loadDicomAsset(path,prefix)).arrayBuffer()) === hash }
  catch { return false }
}
export async function loadDicomManifest(photo,scope) {
  const prefix=studyPrefix({...scope,id:photo.id,snapshot:photo.dicom?.snapshot})
  const blob=await loadDicomAsset(`${prefix}manifest.json`,prefix)
  if (await sha256(await blob.arrayBuffer()) !== photo.dicom.manifestHash) throw Error('file_changed')
  const manifest=JSON.parse(await blob.text())
  if (manifest.version!==2 || !Array.isArray(manifest.instances) || !manifest.instances.length || manifest.instances.length>10000) throw Error('invalid_dicom')
  let frameCount=0, totalSize=0
  for (const instance of manifest.instances) {
    if (!Array.isArray(instance.parts) || !instance.parts.length || instance.parts.length>103 || !Array.isArray(instance.previews) || !instance.previews.length || instance.previews.length>10000 || !/^[a-f0-9]{64}$/.test(instance.sha256)) throw Error('invalid_dicom')
    for (const part of [...instance.parts,...instance.previews]) {
      validateAsset(part.path,prefix)
      if (!/^[a-f0-9]{64}$/.test(part.sha256)) throw Error('invalid_dicom')
    }
    if (!Number.isSafeInteger(instance.size) || instance.size<132 || instance.size>512*1024*1024) throw Error('invalid_dicom')
    frameCount+=instance.previews.length; totalSize+=instance.size
  }
  if (frameCount>10000 || totalSize>2*1024*1024*1024) throw Error('dicom_study_too_large')
  return {manifest,prefix}
}
export async function verifiedDicomAsset(asset,prefix) {
  const blob=await loadDicomAsset(asset.path,prefix)
  if (await sha256(await blob.arrayBuffer())!==asset.sha256) throw Error('file_changed')
  return blob
}
export async function downloadDicomInstance(instance,prefix) {
  const parts=[]
  for (const part of instance.parts) parts.push(await verifiedDicomAsset(part,prefix))
  const file=new Blob(parts,{type:'application/dicom'})
  if (file.size!==instance.size || await sha256(await file.arrayBuffer())!==instance.sha256) throw Error('file_changed')
  return file
}
export async function deleteDicomStudy(photo,scope) {
  if (!photo.dicom?.snapshot) return
  const {manifest,prefix}=await loadDicomManifest(photo,scope)
  const paths=manifest.instances.flatMap(i=>[...i.parts,...i.previews].map(p=>p.path))
  paths.push(`${prefix}manifest.json`)
  for (let index=0;index<paths.length;index+=100) {
    const batch=paths.slice(index,index+100)
    if (!isCloud) { await Promise.all(batch.map(p=>deleteImage(`dicom:${p}`))); continue }
    const {error}=await timeout(supabase.storage.from(BUCKET).remove(batch))
    if (error) throw error
  }
}
