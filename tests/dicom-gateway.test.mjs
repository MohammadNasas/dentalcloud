import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createServer } from 'node:net'
const require = createRequire(import.meta.url)
const { DicomGateway, validateSettings, buildConfig, boundedResponse } = require('../electron/dicom-gateway.cjs')
const run = promisify(execFile)
const settings = { sourceAet: 'XRAYTEST', sourceHost: '127.0.0.1', port: 11112 }

test('study pagination reaches arrivals beyond 5000 completed studies without skipping a partial page', async () => {
  const gateway = new DicomGateway({})
  gateway.running = true; gateway.state = { studyCompleted: {} }
  const ids = Array.from({ length: 5121 }, (_, i) => String(i))
  for (let i = 0; i < 5001; i++) gateway.state.studyCompleted[ids[i]] = { snapshot: 'done' }
  gateway.json = async route => {
    const query = new URL(route, 'http://local').searchParams
    const start = Number(query.get('since'))
    return ids.slice(start, start + Number(query.get('limit')))
  }
  gateway.studySnapshot = async id => ({ id, snapshot: 'done', instances: [], ids: ['instance'] })
  let cursor = 0, found = []
  do {
    const result = await gateway.studies(cursor)
    found.push(...result.pending.map(p => p.id))
    cursor = result.nextCursor
  } while (cursor !== null)
  assert.deepEqual(found, ids.slice(5001))
  await assert.rejects(gateway.studies(-1), /invalid_scope/)
})

test('transfer-cache cleanup removes only named temporary copies and preserves source storage', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-dicom-cache-'))
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('dc-dicom-cache-'))
    await fs.rm(root, { recursive: true, force: true })
  })
  const gateway = new DicomGateway({}); gateway.directory = root
  const cache = path.join(root, 'transfer-cache'); await fs.mkdir(cache)
  const id = '11111111-22222222-33333333-44444444-55555555'
  await fs.writeFile(path.join(cache, id + '.dcm'), 'temporary')
  await fs.writeFile(path.join(cache, id + '.dcm.part'), 'interrupted')
  await fs.writeFile(path.join(cache, 'unrelated.txt'), 'keep')
  await fs.mkdir(path.join(root, 'storage'))
  await fs.writeFile(path.join(root, 'storage', 'original.dcm'), 'original')
  await gateway.clearTransferCache()
  assert.deepEqual(await fs.readdir(cache), ['unrelated.txt'])
  assert.equal(await fs.readFile(path.join(root, 'storage', 'original.dcm'), 'utf8'), 'original')
})

test('DICOM configuration accepts explicit local senders and denies querying, execution and remote REST access', () => {
  const config = buildConfig({ directory: '/tmp/local', restPort: 22222, password: 'test', name: 'test', settings })
  assert.equal(config.DicomAlwaysAllowStore, false)
  assert.equal(config.DicomCheckModalityHost, true)
  assert.equal(config.DicomCheckCalledAet, true)
  assert.equal(config.DicomModalities.imaging.AllowFind, false)
  assert.equal(config.DicomModalities.imaging.AllowMove, false)
  assert.equal(config.DicomModalities.imaging.AllowStore, true)
  assert.deepEqual(config.HttpBindAddresses, ['127.0.0.1'])
  assert.equal(config.AuthenticationEnabled, true)
  assert.equal(config.RemoteAccessAllowed, false)
  assert.equal(config.ExecuteLuaEnabled, false)
  assert.equal(config.RestApiWriteToFileSystemEnabled, false)
  assert.equal(config.MaximumStorageMode, 'Reject')
  assert.equal(config.OverwriteInstances, 'Never')
  for (const change of [{ sourceHost: '8.8.8.8' }, { sourceHost: 'localhost' }, { sourceHost: '192.168.0.999' }, { sourceAet: 'bad\\name' }, { port: 0 }, { port: 65536 }]) {
    assert.throws(() => validateSettings({ ...settings, ...change }), /invalid_dicom_settings/)
  }
})

test('DICOM response reads reject oversized bodies, failed responses and traversal IDs', async () => {
  await assert.rejects(boundedResponse(new Response('12345'), 4), /dicom_too_large/)
  await assert.rejects(boundedResponse(new Response('secret', { status: 401 }), 100), /dicom_unavailable/)
  const gateway = new DicomGateway({})
  assert.throws(() => gateway.id('../system'), /file_unavailable/)
  assert.throws(() => gateway.id('http://example.com'), /file_unavailable/)
})

// Synthetic uncompressed secondary capture. No real patient or clinical image.
function dicomFixture(modality = 'OT', options={}) {
  const uid = `2.25.${BigInt('0x' + Buffer.from(crypto.randomUUID().replaceAll('-', ''), 'hex').toString('hex'))}`
  const element = (group, tag, vr, value) => {
    let bytes = Buffer.isBuffer(value) ? value : Buffer.from(value)
    if (bytes.length % 2) bytes = Buffer.concat([bytes, Buffer.from([vr === 'UI' ? 0 : 32])])
    const long = ['OB','OW','UN','SQ','UT'].includes(vr), header = Buffer.alloc(long ? 12 : 8)
    header.writeUInt16LE(group,0); header.writeUInt16LE(tag,2); header.write(vr,4)
    if (long) header.writeUInt32LE(bytes.length,8); else header.writeUInt16LE(bytes.length,6)
    return Buffer.concat([header,bytes])
  }
  const us = value => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b }
  const sop = '1.2.840.10008.5.1.4.1.1.7'
  const meta = Buffer.concat([
    element(2,1,'OB',Buffer.from([0,1])), element(2,2,'UI',sop), element(2,3,'UI',uid),
    element(2,16,'UI','1.2.840.10008.1.2.1'), element(2,18,'UI','2.25.12345'),
  ])
  const length = Buffer.alloc(4); length.writeUInt32LE(meta.length)
  return Buffer.concat([Buffer.alloc(128),Buffer.from('DICM'),element(2,0,'UL',length),meta,
    element(8,22,'UI',sop),element(8,24,'UI',uid),element(8,96,'CS',modality),
    element(16,16,'PN','SYNTHETIC^TEST'),element(16,32,'LO','1001'),
    element(32,13,'UI',options.studyUid || uid+'.1'),element(32,14,'UI',options.seriesUid || uid+'.2'),
    element(40,2,'US',us(1)),element(40,4,'CS','MONOCHROME2'),
    element(40,8,'IS',String(options.frames || 1)),
    element(40,16,'US',us(options.dimension || 16)),element(40,17,'US',us(options.dimension || 16)),
    element(40,256,'US',us(8)),element(40,257,'US',us(8)),element(40,258,'US',us(7)),element(40,259,'US',us(0)),
    element(0x7fe0,16,'OB',Buffer.alloc((options.dimension || 16)**2*(options.frames || 1),127)),
  ])
}

test('real C-STORE, multi-frame CBCT, chunked originals, sender rejection, persistence and late-arrival guard', { skip: !process.env.DC_ORTHANC_EXE || !process.env.DC_STORESCU_EXE, timeout: 90000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-dicom-test-'))
  const disk = new Map()
  const options = { root, load: async key => structuredClone(disk.get(key)), save: async (key,value) => disk.set(key,structuredClone(value)) }
  const gateway = new DicomGateway(options)
  t.after(async () => {
    await gateway.stop()
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('dc-dicom-test-'))
    await fs.rm(root,{recursive:true,force:true})
  })
  const port = await new Promise(resolve => { const server = createServer(); server.listen(0,'127.0.0.1',()=>{ const p=server.address().port; server.close(()=>resolve(p)) }) })
  const input = { ...settings, port }, scope = { clinicId: 'test-clinic', userId: 'test-doctor' }
  const source = path.join(root,'synthetic.dcm'); await fs.writeFile(source,dicomFixture())
  await gateway.start(scope,process.env.DC_ORTHANC_EXE,input)
  assert.equal((await gateway.list()).pending.length,0)
  const send = aet => run(process.env.DC_STORESCU_EXE,['-aet',aet,'-aec','DENTALCLOUD','127.0.0.1',String(port),source],{windowsHide:true,timeout:10000})
  await assert.rejects(send('UNTRUSTED'))
  assert.equal((await gateway.list()).pending.length,0)
  await send('XRAYTEST')
  const first = (await gateway.list()).pending[0]
  assert.equal(first.dicomPatientId,'1001'); assert.equal(first.supported,true)
  assert.match((await gateway.preview(first.id)).dataUrl,/^data:image\/png;base64,/)
  await assert.rejects(gateway.read(first.id,'patient-one'),/different_patient/)
  await gateway.claim(first.id,'patient-one')
  await assert.rejects(gateway.claim(first.id,'patient-two'),/different_patient/)
  const original = await gateway.read(first.id,'patient-one')
  assert.equal(original.original.toString('ascii',128,132),'DICM')
  assert.equal(original.sha256.length,64)
  await send('XRAYTEST')
  assert.equal((await gateway.list()).pending.length,1)
  await gateway.stop()
  await gateway.start(scope,process.env.DC_ORTHANC_EXE,input)
  assert.equal((await gateway.list()).pending[0].patientId,'patient-one')
  await gateway.finish(first.id,'patient-one')
  assert.equal((await gateway.list()).pending.length,0)
  assert.equal((await gateway.read(first.id,'patient-one')).sha256,original.sha256)
  const studyUid='2.25.888812345', seriesUid=studyUid+'.1'
  await fs.writeFile(source,dicomFixture('CT',{studyUid,seriesUid,frames:6,dimension:1024})); await send('XRAYTEST')
  const ct = (await gateway.list()).pending[0]
  assert.equal(ct.supported,true); assert.equal(ct.frames,6)
  assert.match((await gateway.preview(ct.id,5)).dataUrl,/^data:image\/png/)
  const waitStable=async()=>{
    for(let i=0;i<35;i++){
      const s=(await gateway.studies()).pending.find(s=>s.studyUid===studyUid)
      if(s?.stable)return s
      await new Promise(resolve=>setTimeout(resolve,500))
    }
    throw Error('Study did not become stable')
  }
  const study=await waitStable()
  const plan=await gateway.planStudy(study.id,study.snapshot,'patient-one')
  assert.equal(plan.instances[0].frames,6)
  await assert.rejects(gateway.planStudy(study.id,study.snapshot,'patient-two'),/different_patient/)
  const prepared=await gateway.prepareInstance(study.id,study.snapshot,'patient-one',ct.id)
  assert.equal(prepared.chunks,2)
  const chunks=[]
  for(let i=0;i<prepared.chunks;i++)chunks.push((await gateway.chunk(study.id,study.snapshot,'patient-one',ct.id,i)).bytes)
  assert.equal(require('node:crypto').createHash('sha256').update(Buffer.concat(chunks)).digest('hex'),prepared.sha256)
  await gateway.checkpoint(study.id,study.snapshot,'patient-one',`${ct.id}/chunk0`,prepared.sha256)
  await gateway.releaseInstance(ct.id)
  await assert.rejects(gateway.chunk(study.id,study.snapshot,'patient-one',ct.id,0),/file_unavailable/)
  await fs.writeFile(source,dicomFixture('CT',{studyUid,seriesUid,frames:1})); await send('XRAYTEST')
  await assert.rejects(gateway.finishStudy(study.id,study.snapshot,'patient-one'),/dicom_study_changed/)
  const expanded=await waitStable()
  assert.equal(expanded.instanceCount,2)
  const newPlan=await gateway.planStudy(expanded.id,expanded.snapshot,'patient-one')
  assert.equal(newPlan.instances.reduce((n,i)=>n+i.frames,0),7)
  await gateway.finishStudy(expanded.id,expanded.snapshot,'patient-one')
  assert.equal((await gateway.studies()).pending.some(s=>s.id===expanded.id),false)
})
