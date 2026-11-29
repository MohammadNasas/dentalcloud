// Original bytes and every rendered frame precede metadata and queue acknowledgement.
export async function importDicomStudy({ bridge, session, item, patientId, clinicId, media, saveImage, updatePatient, isCurrent, onProgress=()=>{} }) {
  const check=()=>{ if (!isCurrent()) throw Error('scope_changed') }
  const checked=value=>{ if (value?.error) throw Error(value.error); return value }
  check()
  const plan=checked(await bridge.planDicom(session,item.id,item.snapshot,patientId)); check()
  const id=`dicom_${await media.sha256(new TextEncoder().encode(plan.id))}`
  const prefix=media.studyPrefix({clinicId,patientId,id,snapshot:plan.snapshot})
  const manifest={version:2,studyUid:plan.studyUid,snapshot:plan.snapshot,receivedAt:new Date().toISOString(),instances:[]}
  let cover=null, completed=0
  const total=plan.instances.reduce((sum,i)=>sum+Math.ceil(i.size/(5*1024*1024))+i.frames,0)
  const context=[session,plan.id,plan.snapshot,patientId]
  async function asset(instanceId,key,suffix,type,obtain) {
    check()
    const checkpoint=`${instanceId}/${key}`, path=`${prefix}${instanceId}/${suffix}`
    const hash=plan.uploaded?.[checkpoint]
    if (hash && await media.hasDicomAsset(path,hash,prefix)) {
      check(); onProgress({done:++completed,total}); return {path,sha256:hash}
    }
    const bytes=await obtain(); check()
    const digest=await media.sha256(bytes); check()
    await media.saveDicomAsset(path,new Blob([bytes],{type}),prefix); check()
    checked(await bridge.dicomCheckpoint(...context,checkpoint,digest)); check()
    onProgress({done:++completed,total})
    return {path,sha256:digest}
  }
  for (const instance of plan.instances) {
    check()
    try {
    const prepared=checked(await bridge.prepareDicom(...context,instance.id)); check()
    const entry={...instance,size:prepared.size,sha256:prepared.sha256,parts:[],previews:[]}
    for (let index=0;index<prepared.chunks;index++) {
      entry.parts.push(await asset(instance.id,`chunk${index}`,`chunk${index}.bin`,'application/octet-stream',async()=>{
        const data=checked(await bridge.dicomChunk(...context,instance.id,index))
        const bytes=new Uint8Array(data.bytes)
        if (await media.sha256(bytes)!==data.sha256) throw Error('file_changed')
        return bytes
      }))
    }
    for (let frame=0;frame<instance.frames;frame++) {
      const preview=await asset(instance.id,`frame${frame}`,`frame${frame}.png`,'image/png',async()=>{
        const data=checked(await bridge.previewDicom(session,instance.id,frame))
        if (!/^data:image\/png;base64,/.test(data.dataUrl || '')) throw Error('invalid_image')
        return Uint8Array.from(atob(data.dataUrl.split(',')[1]),c=>c.charCodeAt(0))
      })
      entry.previews.push(preview); cover ||= preview
    }
    manifest.instances.push(entry)
    } finally {
      // The authoritative original stays in Orthanc; only its temporary transfer
      // copy is released, including when an upload is paused or fails.
      await bridge.releaseDicom(session,instance.id).catch(()=>{})
    }
    check()
  }
  checked(await bridge.verifyDicomStudy(session,plan.id,plan.snapshot,patientId)); check()
  const manifestBytes=new TextEncoder().encode(JSON.stringify(manifest))
  const manifestHash=await media.sha256(manifestBytes)
  await media.saveDicomAsset(`${prefix}manifest.json`,new Blob([manifestBytes],{type:'application/json'}),prefix); check()
  const coverBlob=await media.verifiedDicomAsset(cover,prefix); check()
  const bytes=new Uint8Array(await coverBlob.arrayBuffer())
  let binary=''; for (let offset=0;offset<bytes.length;offset+=8192) binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192))
  const storagePath=await saveImage(id,`data:image/png;base64,${btoa(binary)}`,{clinicId,patientId}); check()
  const photo={id,category:'xray',caption:plan.name,date:manifest.receivedAt,source:'dicom',...(storagePath?{storagePath}:{}),
    dicom:{version:2,snapshot:plan.snapshot,manifestHash,instanceCount:manifest.instances.length,
      frameCount:manifest.instances.reduce((n,i)=>n+i.frames,0),size:plan.size,previewOnly:true}}
  const saved=await updatePatient(patientId,latest=>{
    check()
    return {photos:[...(latest.photos || []).filter(p=>p.id!==id),photo]}
  })
  if (!saved?.photos?.some(p=>p.id===id && p.dicom?.snapshot===plan.snapshot)) throw Error('save_failed')
  check(); checked(await bridge.finishDicomStudy(session,plan.id,plan.snapshot,patientId))
  return photo
}
