import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { importXrayImage } from '../src/lib/xrayImport.js'
const require = createRequire(import.meta.url)
const { XrayReceiver, MAX_BYTES } = require('../electron/xray-receiver.cjs')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP9sAAAAASUVORK5CYII=', 'base64')
const scope = { clinicId: 'clinic-one', userId: 'doctor-one' }
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-xray-test-'))
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('dc-xray-test-'))
    await fs.rm(root, { recursive: true, force: true })
  })
  const folder = path.join(root, 'exports'); await fs.mkdir(folder)
  const disk = new Map(); let now = Date.now() + 1000
  const options = { now: () => now, stableMs: 100, load: async key => structuredClone(disk.get(key)), save: async (key, state) => disk.set(key, structuredClone(state)) }
  const receiver = new XrayReceiver(options)
  await receiver.activate(scope)
  const settle = async () => { await receiver.scan(scope); now += 101; return receiver.scan(scope) }
  return { root, folder, receiver, options, settle, advance: () => { now += 101 } }
}

test('receiver skips historical files, waits for a complete stable export and preserves original bytes', async t => {
  const { folder, receiver, settle } = await fixture(t)
  await fs.writeFile(path.join(folder, 'old.png'), png)
  await receiver.choose(scope, folder)
  assert.equal((await settle()).pending.length, 0)
  await fs.writeFile(path.join(folder, 'new.png'), png.subarray(0, -12))
  assert.equal((await settle()).pending.length, 0)
  await fs.appendFile(path.join(folder, 'new.png'), png.subarray(-12))
  assert.equal((await receiver.scan(scope)).pending.length, 0)
  const pending = (await settle()).pending
  assert.equal(pending.length, 1)
  const image = await receiver.read(scope, pending[0].id, 'patient-one')
  assert.equal(image.dataUrl, `data:image/png;base64,${png.toString('base64')}`)
  assert.equal(pending[0].name, 'new.png')
  assert.equal((await settle()).pending.length, 1)
})

test('queue survives restart, locks retries to the selected patient and deduplicates renamed exports', async t => {
  const { folder, receiver, options, settle } = await fixture(t)
  await receiver.choose(scope, folder)
  await fs.mkdir(path.join(folder, 'patient'))
  await fs.writeFile(path.join(folder, 'patient', 'export.png'), png)
  const item = (await settle()).pending[0]
  await receiver.claim(scope, item.id, 'patient-one')
  const reopened = new XrayReceiver(options)
  assert.equal((await reopened.activate(scope)).pending[0].patientId, 'patient-one')
  await assert.rejects(reopened.read(scope, item.id, 'patient-two'), /different_patient/)
  await assert.rejects(reopened.finish(scope, item.id, 'patient-two'), /different_patient/)
  await assert.rejects(receiver.choose(scope, folder), /pending_files/)
  await receiver.finish(scope, item.id, 'patient-one')
  await fs.copyFile(path.join(folder, 'patient', 'export.png'), path.join(folder, 'duplicate.png'))
  assert.equal((await settle()).pending.length, 0)
  assert.equal((await fs.readFile(path.join(folder, 'patient', 'export.png'))).length, png.length)
})

test('scope changes block stale operations and keep clinic/user queues separate', async t => {
  const { folder, receiver, settle } = await fixture(t)
  await receiver.choose(scope, folder)
  await fs.writeFile(path.join(folder, 'new.png'), png)
  await settle()
  const other = { clinicId: 'other', userId: 'doctor-one' }
  assert.equal((await receiver.activate(other)).folder, null)
  await assert.rejects(receiver.scan(scope), /scope_changed/)
  assert.equal((await receiver.activate(scope)).pending.length, 1)
})

test('changed and missing source files are never attached under an old digest', async t => {
  const { folder, receiver, settle } = await fixture(t)
  await receiver.choose(scope, folder)
  const file = path.join(folder, 'new.png')
  await fs.writeFile(file, png)
  const item = (await settle()).pending[0]
  const changed = Buffer.from(png); changed[45] ^= 1
  await fs.writeFile(file, changed)
  await assert.rejects(receiver.read(scope, item.id, 'patient-one'), /file_changed/)
  await fs.unlink(file)
  await assert.rejects(receiver.read(scope, item.id, 'patient-one'))
  assert.equal((await receiver.scan(scope)).pending.length, 1, 'a missing source must remain visibly unresolved')
})

test('unsupported, oversized, corrupt images and path traversal are not imported', async t => {
  const { folder, receiver, settle } = await fixture(t)
  await receiver.choose(scope, folder)
  await fs.writeFile(path.join(folder, 'study.dcm'), 'DICOM')
  await fs.writeFile(path.join(folder, 'fake.png'), 'not an image')
  await fs.writeFile(path.join(folder, 'too-large.png'), Buffer.alloc(MAX_BYTES + 1))
  const result = await settle()
  assert.equal(result.pending.length, 0)
  assert.equal(result.unsupported, 1); assert.equal(result.oversized, 1)
  await assert.rejects(receiver.readFile('../private.png'), /file_unavailable/)
})

test('directory junctions cannot expose images outside the approved folder', async t => {
  const { root, folder, receiver, settle } = await fixture(t)
  const outside = path.join(root, 'outside'); await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'private.png'), png)
  await receiver.choose(scope, folder)
  await fs.symlink(outside, path.join(folder, 'linked'), 'junction')
  assert.equal((await settle()).pending.length, 0)
  await assert.rejects(receiver.readFile(path.join('linked', 'private.png')), /file_unavailable/)
})

test('failed upload and failed patient save keep the queue pending; retry is idempotent', async () => {
  const item = { id: 'a'.repeat(64), receivedAt: '2026-11-27T12:00:00Z' }
  let patient = { photos: [] }, uploads = [], finished = 0, online = false, saveWorks = false
  const bridge = { claim: async () => ({}), read: async () => ({ dataUrl: 'original', name: 'export.png' }), finish: async () => { finished++; return {} } }
  const args = { bridge, session: 's', item, patientId: 'p', clinicId: 'c', isCurrent: () => true,
    saveImage: async id => { uploads.push(id); if (!online) throw Error('offline'); return 'c/p/original.png' },
    updatePatient: async (id, patch) => { patient = { ...patient, ...patch(patient) }; return saveWorks ? patient : null } }
  await assert.rejects(importXrayImage(args), /offline/)
  assert.equal(finished, 0); assert.equal(patient.photos.length, 0)
  online = true
  await assert.rejects(importXrayImage(args), /save_failed/)
  assert.equal(finished, 0); assert.equal(patient.photos.length, 1)
  saveWorks = true
  await importXrayImage(args)
  assert.equal(patient.photos.length, 1); assert.equal(finished, 1)
  assert.equal(new Set(uploads).size, 1)
})

test('profile switch during an upload prevents metadata writes and acknowledgement', async () => {
  let active = true
  await assert.rejects(importXrayImage({ item: { id: 'a'.repeat(64) }, patientId: 'p', clinicId: 'c', session: 's', isCurrent: () => active,
    bridge: { claim: async () => ({}), read: async () => ({ dataUrl: 'original' }), finish: async () => assert.fail('must not acknowledge') },
    saveImage: async () => { active = false; return 'uploaded' }, updatePatient: async () => assert.fail('must not update switched profile') }), /scope_changed/)
})

test('cloud image storage preserves original PNG bytes and MIME type without resizing', async () => {
  const source = await fs.readFile(new URL('../src/lib/media.js', import.meta.url), 'utf8')
  const isolated = source.replace("import { isCloud, supabase } from './supabaseClient'", `
    const isCloud = true;
    export const uploads = [];
    const supabase = { storage: { from: bucket => ({ upload: async (path, blob, options) => {
      uploads.push({ bucket, path, blob, options }); return {};
    } }) } };
  `)
  const media = await import(`data:text/javascript;base64,${Buffer.from(isolated).toString('base64')}`)
  const savedPath = await media.savePatientImage('xray-test', `data:image/png;base64,${png.toString('base64')}`, { clinicId: 'c', patientId: 'p' })
  assert.equal(savedPath, 'c/p/xray-test.png')
  assert.equal(media.uploads[0].options.contentType, 'image/png')
  assert.deepEqual(Buffer.from(await media.uploads[0].blob.arrayBuffer()), png)
  assert.equal(media.patientImagePath({ clinicId: 'c', patientId: 'p', imageId: 'old' }), 'c/p/old.jpg')
  await assert.rejects(media.savePatientImage('bad', 'data:image/svg+xml;base64,PHN2Zz4=', { clinicId: 'c', patientId: 'p' }), /Unsupported/)
})

test('native bridge only accepts the main app document, never child frames or foreign pages', async () => {
  const source = await fs.readFile(new URL('../electron/xray-ipc.cjs', import.meta.url), 'utf8')
  const directory = path.resolve('electron')
  const sandbox = { require: name => name === 'electron' ? {} : name.startsWith('./') ? require(`../electron/${name.slice(2)}`) : require(name), module: { exports: {} }, __dirname: directory, URL }
  vm.runInNewContext(source, sandbox)
  const { trustedSender } = sandbox.module.exports
  const frame = { url: new URL('../dist/index.html', import.meta.url).href + '#/patients/p' }
  const webContents = { mainFrame: frame }, win = { isDestroyed: () => false, webContents }
  assert.equal(trustedSender({ sender: webContents, senderFrame: frame }, win, false), true)
  assert.equal(trustedSender({ sender: webContents, senderFrame: { ...frame } }, win, false), false)
  frame.url = 'https://attacker.example/index.html'
  assert.equal(trustedSender({ sender: webContents, senderFrame: frame }, win, false), false)
  frame.url = 'http://localhost:5173/'; assert.equal(trustedSender({ sender: webContents, senderFrame: frame }, win, true), true)
  frame.url = 'http://localhost:51730/'; assert.equal(trustedSender({ sender: webContents, senderFrame: frame }, win, true), false)
})
