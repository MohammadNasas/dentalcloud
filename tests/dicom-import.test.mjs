import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {importDicomStudy} from '../src/lib/dicomImport.js'
const code=(await readFile(new URL('../src/lib/dicomMedia.js',import.meta.url),'utf8'))
  .replace("import { isCloud, supabase } from './supabaseClient'","const isCloud=true; const supabase=globalThis.dicomStorageTest")
  .replace("import { putImage, getImage, deleteImage } from './media'",'')
const objects=new Map(), uploads=[]
let failingSuffix=null
globalThis.dicomStorageTest={storage:{from:()=>({
  upload:async(path,blob)=>{if(failingSuffix&&path.endsWith(failingSuffix))return{error:Error('offline')};objects.set(path,blob);uploads.push(path);return{}},
  download:async path=>objects.has(path)?{data:objects.get(path)}:{error:Error('missing')},
  remove:async paths=>{paths.forEach(p=>objects.delete(p));return{}},
})}}
const media=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
function fixture(){
  objects.clear();uploads.length=0;failingSuffix=null
  const id='11111111-22222222-33333333-44444444-55555555', snapshot='a'.repeat(64)
  const original=new Uint8Array(1024);original.set(new TextEncoder().encode('DICM'),128)
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP9sAAAAASUVORK5CYII=','base64'))
  const plan={id,snapshot,studyUid:'2.25.1',size:1024,name:'Synthetic CBCT',instances:[{id,frames:3,size:1024,modality:'CT'}],uploaded:{}}
  let saved={photos:[]}, acknowledged=0, current=true, metadataFail=false, changed=false, coverFail=false
  const bridge={
    planDicom:async()=>structuredClone(plan),
    prepareDicom:async()=>({sha256:await media.sha256(original),size:1024,chunks:1}),
    dicomChunk:async()=>({bytes:original,sha256:await media.sha256(original)}),
    previewDicom:async()=>({dataUrl:`data:image/png;base64,${Buffer.from(png).toString('base64')}`}),
    dicomCheckpoint:async(s,study,snapshot,patient,key,hash)=>{plan.uploaded[key]=hash;return{}},
    releaseDicom:async()=>({}),
    verifyDicomStudy:async()=>changed?{error:'dicom_study_changed'}:{},
    finishDicomStudy:async()=>{acknowledged++;return{}},
  }
  const options={bridge,session:'s',item:{id,snapshot},patientId:'patient',clinicId:'clinic',media,
    saveImage:async()=>{if(coverFail)throw Error('cover failed');return'cover.png'},
    updatePatient:async(pid,fn)=>{const draft={...saved,...fn(saved)};if(metadataFail)throw Error('metadata failed');saved=draft;return saved},isCurrent:()=>current}
  return {options,plan,original,get saved(){return saved},get acknowledged(){return acknowledged},set metadataFail(v){metadataFail=v},set current(v){current=v},set changed(v){changed=v},set coverFail(v){coverFail=v}}
}
test('complete CBCT stores all frames and reassembles byte-exact original from private parts',async()=>{
  const f=fixture();const photo=await importDicomStudy(f.options)
  assert.equal(f.acknowledged,1);assert.equal(photo.dicom.frameCount,3)
  const {manifest,prefix}=await media.loadDicomManifest(photo,{clinicId:'clinic',patientId:'patient'})
  assert.equal(manifest.instances[0].previews.length,3)
  const original=await media.downloadDicomInstance(manifest.instances[0],prefix)
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()),f.original)
  await assert.rejects(media.loadDicomManifest(photo,{clinicId:'other-clinic',patientId:'patient'}))
  await media.deleteDicomStudy(photo,{clinicId:'clinic',patientId:'patient'})
  assert.equal(objects.size,0)
})
test('interrupted frame upload resumes verified parts without duplicating study or acknowledging early',async()=>{
  const f=fixture();failingSuffix='frame1.png'
  await assert.rejects(importDicomStudy(f.options),/dicom_storage_unavailable/)
  assert.equal(f.acknowledged,0);assert.equal(f.saved.photos.length,0)
  const uploadedBefore=uploads.filter(p=>p.endsWith('chunk0.bin')).length
  failingSuffix=null;await importDicomStudy(f.options)
  assert.equal(uploads.filter(p=>p.endsWith('chunk0.bin')).length,uploadedBefore)
  assert.equal(f.saved.photos.length,1);assert.equal(f.acknowledged,1)
  f.metadataFail=true;await assert.rejects(importDicomStudy(f.options),/metadata failed/)
  assert.equal(f.acknowledged,1)
  f.metadataFail=false;await importDicomStudy(f.options)
  assert.equal(f.saved.photos.length,1)
})
test('profile switch, cover failure and late-arriving instances never acknowledge an incomplete transfer',async()=>{
  let f=fixture();const save=f.options.media.saveDicomAsset
  f.options.media={...media,saveDicomAsset:async(...args)=>{await save(...args);f.current=false}}
  await assert.rejects(importDicomStudy(f.options),/scope_changed/);assert.equal(f.acknowledged,0);assert.equal(f.saved.photos.length,0)
  f=fixture();f.changed=true;await assert.rejects(importDicomStudy(f.options),/dicom_study_changed/);assert.equal(f.saved.photos.length,0)
  f=fixture();f.coverFail=true;await assert.rejects(importDicomStudy(f.options),/cover failed/);assert.equal(f.acknowledged,0)
})
test('modified chunks and traversal paths are rejected; damaged resume assets are uploaded again',async()=>{
  const f=fixture();f.metadataFail=true;await assert.rejects(importDicomStudy(f.options))
  const chunk=[...objects.keys()].find(p=>p.endsWith('chunk0.bin'))
  objects.set(chunk,new Blob(['tampered']))
  f.metadataFail=false;const photo=await importDicomStudy(f.options)
  assert.equal(uploads.filter(p=>p===chunk).length,2)
  const {manifest,prefix}=await media.loadDicomManifest(photo,{clinicId:'clinic',patientId:'patient'})
  objects.set(chunk,new Blob(['tampered']))
  await assert.rejects(media.downloadDicomInstance(manifest.instances[0],prefix),/file_changed/)
  assert.throws(()=>media.validateAsset(prefix+'../other/manifest.json',prefix),/invalid_dicom_path/)
  await assert.rejects(media.loadDicomAsset(chunk,prefix.replace('clinic/','other/')),/invalid_dicom_path/)
})
