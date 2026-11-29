import test from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { writeStudyZip } from '../src/lib/studyZip.js'
const {DicomExport}=createRequire(import.meta.url)('../electron/dicom-export.cjs')

test('streamed ZIP retains every byte, CRC and file, including chunk boundaries',async()=>{
  const pieces=[],a=Buffer.from('original DICOM one'),b=Buffer.alloc(6*1024*1024,123)
  let closed=false
  await writeStudyZip([{name:'DICOM-1.dcm',size:a.length,chunks:[a.subarray(0,4),a.subarray(4)]},{name:'DICOM-2.dcm',size:b.length,chunks:[b.subarray(0,5000000),b.subarray(5000000)]}],{write:async p=>pieces.push(p),close:async()=>{closed=true},abort:async()=>assert.fail('Unexpected abort')})
  const zip=await JSZip.loadAsync(Buffer.concat(pieces),{checkCRC32:true})
  assert.equal(closed,true)
  assert.deepEqual(await zip.file('DICOM-1.dcm').async('nodebuffer'),a)
  assert.deepEqual(await zip.file('DICOM-2.dcm').async('nodebuffer'),b)
})
test('partial ZIP is aborted on cancellation, size mismatch or unsafe names',async()=>{
  for(const [name,size,current]of [['../wrong',1,true],['valid.dcm',9,true],['valid.dcm',1,false]]){
    let aborted=false,closed=false
    await assert.rejects(writeStudyZip([{name,size,chunks:[Uint8Array.of(1)]}],{write:async()=>{},close:async()=>{closed=true},abort:async()=>{aborted=true}},()=>current))
    assert.equal(aborted,true);assert.equal(closed,false)
  }
})
test('native ZIP writer limits writes to the chosen file and rejects stale tokens/out-of-order chunks',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dc-zip-test-')),target=path.join(root,'study.zip')
  const writer=new DicomExport(async()=>target)
  t.after(async()=>{
    if(writer.active)await writer.abort(writer.active.token)
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('dc-zip-test-'))
    await fs.rm(root,{recursive:true,force:true})
  })
  const {token}=await writer.open()
  await assert.rejects(writer.append('wrong',0,[1]),/invalid_export/)
  await assert.rejects(writer.append(token,1,[1]),/invalid_export/)
  await writer.append(token,0,[1,2]);await writer.append(token,1,[3]);await writer.finish(token)
  assert.deepEqual(await fs.readFile(target),Buffer.from([1,2,3]))
  const again=await writer.open();await writer.append(again.token,0,[9]);await writer.abort(again.token)
  assert.deepEqual(await fs.readFile(target),Buffer.from([1,2,3]));assert.equal((await fs.readdir(root)).length,1)
})
