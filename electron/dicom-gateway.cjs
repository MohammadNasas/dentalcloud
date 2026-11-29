// Orthanc is a separately installed local service, never downloaded or executed
// from a renderer-supplied path. The native picker supplies its executable.
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomBytes, createHash } = require('node:crypto')
const { createServer, isIP } = require('node:net')
const { networkInterfaces } = require('node:os')
const hash = value => createHash('sha256').update(value).digest('hex')
const INSTANCE = /^[a-f0-9]{8}(?:-[a-f0-9]{8}){4}$/
const MAX_DICOM = 512 * 1024 * 1024
const CHUNK_BYTES = 5 * 1024 * 1024
const MAX_STUDY = 2 * 1024 * 1024 * 1024
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function validateSettings(input) {
  const aet = String(input?.sourceAet || '').trim()
  const host = String(input?.sourceHost || '').trim()
  const port = Number(input?.port)
  // An explicit private IPv4 sender, never arbitrary Internet hosts/DNS names.
  const parts = host.split('.').map(Number)
  const privateHost = isIP(host) === 4 && (host === '127.0.0.1' || parts[0] === 10 || (parts[0] === 192 && parts[1] === 168) || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31))
  if (!/^[A-Z0-9 _-]{1,16}$/.test(aet) || !privateHost || !Number.isInteger(port) || port < 1024 || port > 65535) throw Error('invalid_dicom_settings')
  return { sourceAet: aet, sourceHost: host, port }
}

function buildConfig({ directory, restPort, password, settings, name }) {
  const { sourceAet, sourceHost, port } = validateSettings(settings)
  return {
    Name: name, StorageDirectory: path.join(directory, 'storage'), IndexDirectory: path.join(directory, 'index'),
    MaximumStorageSize: 8192, MaximumStorageMode: 'Reject', MaximumStorageCacheSize: 32,
    StableAge: 10,
    StorageCompression: false, OverwriteInstances: 'Never', CheckRevisions: true,
    HttpServerEnabled: true, HttpPort: restPort, HttpBindAddresses: ['127.0.0.1'],
    RemoteAccessAllowed: false, AuthenticationEnabled: true, RegisteredUsers: { dentalcloud: password },
    OrthancExplorerEnabled: false, WebDavEnabled: false, ExecuteLuaEnabled: false,
    RestApiWriteToFileSystemEnabled: false, Plugins: [], LuaScripts: [],
    DicomServerEnabled: true, DicomAet: 'DENTALCLOUD', DicomPort: port,
    DicomCheckCalledAet: true, DicomCheckModalityHost: true,
    DicomAlwaysAllowStore: false, DicomAlwaysAllowEcho: false,
    DicomAlwaysAllowFind: false, DicomAlwaysAllowFindWorklist: false,
    DicomAlwaysAllowGet: false, DicomAlwaysAllowMove: false,
    DicomModalities: { imaging: { AET: sourceAet, Host: sourceHost, Port: 104,
      AllowStore: true, AllowEcho: true, AllowFind: false, AllowMove: false, AllowGet: false, AllowFindWorklist: false } },
    LimitFindResults: 100, LimitFindInstances: 100, DicomScpTimeout: 30,
  }
}

async function availablePort() {
  const server = createServer()
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)) })
  })
}

async function boundedResponse(response, maxBytes) {
  if (!response.ok) { await response.body?.cancel(); throw Error('dicom_unavailable') }
  if (Number(response.headers.get('content-length')) > maxBytes) { await response.body?.cancel(); throw Error('dicom_too_large') }
  const chunks = []; let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) throw Error('dicom_too_large')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

class DicomGateway {
  constructor({ root, load, save }) {
    this.root = root; this.load = load; this.save = save
    this.child = null; this.state = null; this.running = false; this.prepared = new Map(); this.plans = new Map()
  }
  async start(scope, executable, input) {
    const settings = validateSettings(input)
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(scope?.clinicId || '') || !/^[a-zA-Z0-9_-]{1,100}$/.test(scope?.userId || '')) throw Error('invalid_scope')
    if (!path.isAbsolute(executable) || !/^orthanc(?:\.exe)?$/i.test(path.basename(executable))) throw Error('dicom_runtime_missing')
    await fs.access(executable)
    await this.stop()
    this.scope = `${scope.clinicId}:${scope.userId}`
    this.state = await this.load(this.scope) || { completed: {}, claims: {} }
    this.state.studyClaims ||= {}; this.state.studyCompleted ||= {}; this.state.uploaded ||= {}
    this.prepared.clear(); this.plans.clear()
    this.directory = path.join(this.root, hash(this.scope))
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
    await this.clearTransferCache()
    this.restPort = await availablePort(); this.password = randomBytes(32).toString('hex')
    this.name = `DentalCloud-${hash(this.scope).slice(0,24)}`
    this.configPath = path.join(this.directory, 'session.json')
    await fs.writeFile(this.configPath, JSON.stringify(buildConfig({ directory: this.directory, restPort: this.restPort, password: this.password, settings, name: this.name })), { mode: 0o600 })
    const child = spawn(executable, ['--no-jobs', '--log-level=error', this.configPath], { windowsHide: true, stdio: 'ignore', shell: false })
    this.child = child; this.settings = settings
    child.on('error', () => { if (this.child === child) this.running = false })
    child.on('exit', () => { if (this.child === child) this.running = false })
    try {
      for (let i = 0; i < 50; i++) {
        if (child.exitCode !== null || child.signalCode !== null) break
        try {
          const system = await this.json('/system')
          if (system.Name !== this.name || system.DicomAet !== 'DENTALCLOUD' || system.DicomPort !== settings.port) throw Error('dicom_unavailable')
          this.running = true
          return this.status()
        } catch { await delay(100) }
      }
      throw Error('dicom_start_failed')
    } catch (error) { await this.stop(); throw error }
  }
  async request(route, { maxBytes = 1024 * 1024, method = 'GET', body } = {}) {
    // Routes are constructed here, not passed through the preload API.
    if (!this.child || !this.password) throw Error('dicom_not_running')
    const response = await fetch(`http://127.0.0.1:${this.restPort}${route}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Basic ${Buffer.from(`dentalcloud:${this.password}`).toString('base64')}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return boundedResponse(response, maxBytes)
  }
  async json(route, options) { return JSON.parse((await this.request(route, options)).toString('utf8')) }
  status() { return { running: this.running, aet: 'DENTALCLOUD', settings: this.settings || null,
    addresses: Object.values(networkInterfaces()).flat().filter(i => i?.family === 'IPv4' && !i.internal).map(i => i.address) } }
  check() { if (!this.running || !this.state) throw Error('dicom_not_running') }
  id(value) { if (!INSTANCE.test(value || '')) throw Error('file_unavailable'); return value }
  async list() {
    this.check()
    // Pagination prevents a completed first page from hiding later arrivals.
    const pending = []; let since = 0, more = true
    while (more && pending.length < 100 && since < 5000) {
      const ids = await this.json(`/instances?since=${since}&limit=100`)
      if (!Array.isArray(ids)) throw Error('dicom_unavailable')
      more = ids.length === 100; since += ids.length
      for (const id of ids) {
        this.id(id)
        if (this.state.completed[id]) continue
        const tags = await this.json(`/instances/${id}/simplified-tags`)
        const info = await this.json(`/instances/${id}`)
        const frames = Number(tags.NumberOfFrames || 1)
        pending.push({ id, patientId: this.state.claims[id] || null,
          dicomPatientId: String(tags.PatientID || '').slice(0,128), patientName: String(tags.PatientName || '').slice(0,256),
          studyUid: String(tags.StudyInstanceUID || ''), seriesUid: String(tags.SeriesInstanceUID || ''),
          modality: String(tags.Modality || ''), frames, size: Number(info.FileSize || 0),
          name: String(tags.SeriesDescription || tags.StudyDescription || 'DICOM').slice(0,128),
          // Never represent a CT/CBCT series or a multi-frame study as one image.
          supported: Number(info.FileSize || 0) <= MAX_DICOM,
        })
        if (pending.length === 100) break
      }
    }
    return { ...this.status(), pending, more: more || pending.length === 100 }
  }
  async preview(id, frame = 0) {
    this.check(); this.id(id)
    if (!Number.isInteger(frame) || frame < 0 || frame >= 10000) throw Error('invalid_frame')
    const bytes = await this.request(`/instances/${id}/frames/${frame}/preview`, { maxBytes: 10 * 1024 * 1024 })
    if (!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw Error('invalid_image')
    return { dataUrl: `data:image/png;base64,${bytes.toString('base64')}` }
  }
  async claim(id, patientId) {
    this.check(); this.id(id)
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(patientId || '') || (this.state.claims[id] && this.state.claims[id] !== patientId)) throw Error('different_patient')
    await this.json(`/instances/${id}`)
    this.state.claims[id] = patientId
    await this.save(this.scope, this.state)
    return { ok: true }
  }
  async read(id, patientId) {
    this.check(); this.id(id)
    if (!patientId || this.state.claims[id] !== patientId) throw Error('different_patient')
    const bytes = await this.request(`/instances/${id}/file`, { maxBytes: MAX_DICOM })
    if (bytes.toString('ascii', 128, 132) !== 'DICM') throw Error('invalid_dicom')
    return { original: bytes, sha256: hash(bytes), ...(await this.preview(id)) }
  }
  async finish(id, patientId) {
    this.check(); this.id(id)
    if (!patientId || this.state.claims[id] !== patientId) throw Error('different_patient')
    this.state.completed[id] = { patientId, at: new Date().toISOString() }
    await this.save(this.scope, this.state)
    // Original DICOM stays in the local service; no deletion via renderer IPC.
    return { ok: true }
  }
  async studySnapshot(id) {
    this.check(); this.id(id)
    const study = await this.json(`/studies/${id}`)
    const instances = await this.json(`/studies/${id}/instances`, { maxBytes: 8 * 1024 * 1024 })
    if (!Array.isArray(instances) || !instances.length || instances.length > 10000) throw Error('dicom_study_too_large')
    const size = instances.reduce((n, i) => n + Number(i.FileSize || 0), 0)
    if (size > MAX_STUDY || instances.some(i => !i.FileSize || i.FileSize > MAX_DICOM)) throw Error('dicom_study_too_large')
    const ids = instances.map(i => this.id(i.ID)).sort()
    return { id, snapshot: hash(ids.join(':')), size, instanceCount: ids.length, ids, instances,
      stable: !!study.IsStable, patientId: this.state.studyClaims[id] || null,
      dicomPatientId: String(study.PatientMainDicomTags?.PatientID || '').slice(0,128),
      patientName: String(study.PatientMainDicomTags?.PatientName || '').slice(0,256),
      name: String(study.MainDicomTags?.StudyDescription || 'DICOM / CBCT').slice(0,128),
      studyUid: String(study.MainDicomTags?.StudyInstanceUID || '') }
  }
  async studies(cursor = 0) {
    this.check()
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > 10000000) throw Error('invalid_scope')
    const pending = []; let since = cursor, more = true
    while (more && pending.length < 100 && since < cursor + 500) {
      const ids = await this.json(`/studies?since=${since}&limit=100`)
      if (!Array.isArray(ids)) throw Error('dicom_unavailable')
      more = ids.length === 100
      for (const id of ids) {
        since++
        try {
          const study = await this.studySnapshot(id)
          if (this.state.studyCompleted[id]?.snapshot === study.snapshot) continue
          const { instances, ids: instanceIds, ...summary } = study
          pending.push({ ...summary, firstInstance: instanceIds[0] })
        } catch (error) {
          if (error.message !== 'dicom_study_too_large') throw error
          pending.push({ id, name: 'DICOM', error: 'dicom_study_too_large', instanceCount: 0 })
        }
        if (pending.length >= 100) { more = more || id !== ids[ids.length - 1]; break }
      }
    }
    return { ...this.status(), pending, more, cursor, nextCursor: more ? since : null }
  }
  async planStudy(id, snapshot, patientId) {
    const study = await this.studySnapshot(id)
    if (study.snapshot !== snapshot || !study.stable) throw Error('dicom_study_changed')
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(patientId || '') || (study.patientId && study.patientId !== patientId)) throw Error('different_patient')
    const instances = []
    for (const info of study.instances) {
      const tags = await this.json(`/instances/${info.ID}/simplified-tags`)
      const frames = Number(tags.NumberOfFrames || 1)
      if (!Number.isSafeInteger(frames) || frames < 1 || frames > 10000) throw Error('dicom_study_too_large')
      instances.push({ id: info.ID, frames, size: info.FileSize, modality: tags.Modality || '',
        seriesUid: tags.SeriesInstanceUID || '', instanceNumber: Number(tags.InstanceNumber || 0),
        position: tags.ImagePositionPatient || '', orientation: tags.ImageOrientationPatient || '' })
    }
    if (instances.reduce((n,i) => n+i.frames,0) > 10000) throw Error('dicom_study_too_large')
    instances.sort((a,b) => a.seriesUid.localeCompare(b.seriesUid) || a.instanceNumber-b.instanceNumber || a.id.localeCompare(b.id))
    const final = await this.studySnapshot(id)
    if (!final.stable || final.snapshot !== snapshot) throw Error('dicom_study_changed')
    this.state.studyClaims[id] = patientId
    await this.save(this.scope,this.state)
    const plan = { id, snapshot, patientId, name: study.name, studyUid: study.studyUid, size: study.size, instances,
      uploaded: this.state.uploaded[`${id}:${snapshot}:${patientId}`] || {} }
    this.plans.set(id,plan)
    return plan
  }
  plan(id, snapshot, patientId, instanceId) {
    this.check()
    const plan = this.plans.get(id)
    if (!plan || plan.snapshot !== snapshot || plan.patientId !== patientId) throw Error('scope_changed')
    if (instanceId && !plan.instances.some(i => i.id === instanceId)) throw Error('file_unavailable')
    return plan
  }
  async prepareInstance(studyId, snapshot, patientId, id) {
    this.plan(studyId,snapshot,patientId,id); this.id(id)
    if (this.prepared.has(id)) return this.prepared.get(id).public
    const dir = path.join(this.directory,'transfer-cache'); await fs.mkdir(dir,{recursive:true,mode:0o700})
    const target = path.join(dir,`${id}.dcm`), temp = `${target}.part`
    const response = await fetch(`http://127.0.0.1:${this.restPort}/instances/${id}/file`, {
      redirect: 'error', signal: AbortSignal.timeout(120000),
      headers: { Authorization: `Basic ${Buffer.from(`dentalcloud:${this.password}`).toString('base64')}` },
    })
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_DICOM) { await response.body?.cancel(); throw Error('dicom_too_large') }
    const handle = await fs.open(temp,'w',0o600), digest = createHash('sha256'); let size = 0
    try {
      for await (const bytes of response.body) {
        size += bytes.length; if (size > MAX_DICOM) throw Error('dicom_too_large')
        digest.update(bytes)
        let offset = 0
        while (offset < bytes.length) { const result = await handle.write(bytes,offset,bytes.length-offset); offset += result.bytesWritten }
      }
      await handle.sync()
    } catch (error) { await handle.close(); await fs.rm(temp,{force:true}); throw error }
    await handle.close(); await fs.rename(temp,target)
    const input = await fs.open(target,'r'), magic = Buffer.alloc(4)
    await input.read(magic,0,4,128); await input.close()
    if (magic.toString() !== 'DICM') throw Error('invalid_dicom')
    const info = { size, sha256: digest.digest('hex'), chunks: Math.ceil(size/CHUNK_BYTES), chunkBytes: CHUNK_BYTES }
    this.prepared.set(id,{ target, public: info })
    return info
  }
  async chunk(studyId,snapshot,patientId,id,index) {
    this.plan(studyId,snapshot,patientId,id)
    const prepared = this.prepared.get(id)
    if (!prepared || !Number.isInteger(index) || index < 0 || index >= prepared.public.chunks) throw Error('file_unavailable')
    const offset = index * CHUNK_BYTES, size = Math.min(CHUNK_BYTES,prepared.public.size-offset)
    const input = await fs.open(prepared.target,'r'), bytes = Buffer.alloc(size)
    try {
      let read = 0
      while (read < size) { const result = await input.read(bytes,read,size-read,offset+read); if (!result.bytesRead) throw Error('file_changed'); read += result.bytesRead }
    } finally { await input.close() }
    return { bytes, sha256: hash(bytes) }
  }
  async checkpoint(studyId,snapshot,patientId,key,sha256) {
    const plan = this.plan(studyId,snapshot,patientId)
    if (!/^[a-f0-9]{64}$/.test(sha256 || '') || !/^[a-f0-9-]+\/(?:chunk|frame)\d+$/.test(key || '') || !plan.instances.some(i => key.startsWith(`${i.id}/`))) throw Error('file_unavailable')
    const journalKey = `${studyId}:${snapshot}:${patientId}`
    this.state.uploaded[journalKey] ||= {}; this.state.uploaded[journalKey][key] = sha256
    await this.save(this.scope,this.state)
    return { ok:true }
  }
  async finishStudy(id,snapshot,patientId) {
    await this.verifyStudy(id,snapshot,patientId)
    this.state.studyCompleted[id] = { snapshot, patientId, at: new Date().toISOString() }
    await this.save(this.scope,this.state)
    return { ok:true }
  }
  async verifyStudy(id,snapshot,patientId) {
    this.plan(id,snapshot,patientId)
    const current = await this.studySnapshot(id)
    if (!current.stable || current.snapshot !== snapshot) throw Error('dicom_study_changed')
    return { ok:true }
  }
  async releaseInstance(id) {
    this.id(id)
    const entry = this.prepared.get(id)
    if (entry) { await fs.rm(entry.target,{force:true}); this.prepared.delete(id) }
    return { ok:true }
  }
  async clearTransferCache() {
    if (!this.directory) return
    const directory = path.join(this.directory, 'transfer-cache')
    let stat
    try { stat = await fs.lstat(directory) } catch (error) { if (error.code === 'ENOENT') return; throw error }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('file_unavailable')
    // Only our named temporary copies, never original Orthanc storage or folders.
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.isFile() && /^[a-f0-9]{8}(?:-[a-f0-9]{8}){4}\.dcm(?:\.part)?$/.test(entry.name)) {
        await fs.rm(path.join(directory, entry.name), { force: true })
      }
    }
    this.prepared.clear()
  }
  async stop() {
    const child = this.child
    this.running = false
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill()
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(3000)])
      if (child.exitCode === null && child.signalCode === null) throw Error('dicom_stop_failed')
    }
    this.child = null; this.password = null
    if (this.configPath) await fs.rm(this.configPath, { force: true })
    await this.clearTransferCache()
    this.plans.clear()
  }
}
module.exports = { DicomGateway, validateSettings, buildConfig, boundedResponse, MAX_DICOM }
