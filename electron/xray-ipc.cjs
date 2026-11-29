const { ipcMain, dialog, safeStorage, app } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { randomUUID } = require('node:crypto')
const { XrayReceiver, digest } = require('./xray-receiver.cjs')
const { DicomGateway } = require('./dicom-gateway.cjs')
const { DicomExport } = require('./dicom-export.cjs')

function trustedSender(event, win, isDev) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return false
  try {
    const url = new URL(event.senderFrame.url)
    if (isDev) return url.origin === 'http://localhost:5173'
    url.hash = ''; url.search = ''
    return url.href === pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href
  } catch { return false }
}

function installXrayIPC(getWindow, isDev) {
  const directory = path.join(app.getPath('userData'), 'xray-receiver')
  const file = scope => path.join(directory, `${digest(scope)}.bin`)
  const encryptedStore = {
    load: async scope => {
      if (!safeStorage.isEncryptionAvailable()) throw Error('encryption_unavailable')
      try { return JSON.parse(safeStorage.decryptString(await fs.readFile(file(scope)))) }
      catch (error) { if (error.code === 'ENOENT') return null; throw Error('state_unavailable') }
    },
    save: async (scope, state) => {
      if (!safeStorage.isEncryptionAvailable()) throw Error('encryption_unavailable')
      await fs.mkdir(directory, { recursive: true })
      const target = file(scope), temp = `${target}.tmp`
      await fs.writeFile(temp, safeStorage.encryptString(JSON.stringify(state)), { mode: 0o600 })
      await fs.rename(temp, target)
    },
  }
  const receiver = new XrayReceiver(encryptedStore)
  const dicom = new DicomGateway({ root: path.join(directory, 'dicom'),
    load: key => encryptedStore.load(`dicom-journal:${key}`),
    save: (key, value) => encryptedStore.save(`dicom-journal:${key}`, value) })
  const exporter=new DicomExport(async()=>{
    const result=await dialog.showSaveDialog(getWindow(),{title:'DentalCloud — Export original DICOM study',defaultPath:'DentalCloud-DICOM.zip',filters:[{name:'ZIP archive',extensions:['zip']}]})
    return result.canceled?null:result.filePath
  })
  const cleanup=()=>{dicom.stop().catch(()=>{});if(exporter.active)exporter.abort(exporter.active.token).catch(()=>{})}
  const settingsKey = () => `dicom-settings:${scope.clinicId}:${scope.userId}`
  const readSettings = () => encryptedStore.load(settingsKey())
  app.on('will-quit',cleanup)
  app.on('web-contents-created', (_, contents) => {
    contents.on('render-process-gone', () => { if (contents === getWindow()?.webContents) cleanup() })
    contents.once('did-finish-load', () => {
      if (contents !== getWindow()?.webContents) return
      contents.on('destroyed',cleanup)
      contents.on('did-start-navigation', (_, __, inPlace, mainFrame) => { if (mainFrame && !inPlace) cleanup() })
    })
  })
  let session = null, scope = null, chain = Promise.resolve()
  const errors = new Set(['invalid_scope', 'scope_changed', 'folder_changed', 'folder_too_large', 'pending_files', 'file_unavailable', 'file_changed', 'different_patient', 'encryption_unavailable', 'state_unavailable', 'invalid_dicom_settings', 'dicom_runtime_missing', 'dicom_start_failed', 'dicom_stop_failed', 'dicom_not_running', 'dicom_unavailable', 'dicom_too_large', 'dicom_study_unsupported', 'invalid_dicom', 'invalid_image'])
  for (const code of ['invalid_frame','dicom_study_too_large','dicom_study_changed']) errors.add(code)
  for(const code of ['export_busy','invalid_export','export_failed'])errors.add(code)
  const register = (method, action) => ipcMain.handle(`xray:${method}`, (event, input = {}) => {
    if (!trustedSender(event, getWindow(), isDev)) return { error: 'untrusted_sender' }
    const run = chain.then(async () => {
      if (!trustedSender(event, getWindow(), isDev)) return { error: 'untrusted_sender' }
      if (!input || typeof input !== 'object') return { error: 'invalid_scope' }
      if (method !== 'open' && !method.startsWith('export-') && (!session || input.session !== session)) return { error: 'scope_changed' }
      try { return await action(input) }
      catch (error) { return { error: errors.has(error.message) ? error.message : 'receiver_unavailable' } }
    })
    chain = run.catch(() => {})
    return run
  })
  register('open', async input => {
    session = null; scope = null
    await dicom.stop()
    const state = await receiver.activate({ clinicId: input.clinicId, userId: input.userId })
    scope = { clinicId: input.clinicId, userId: input.userId }; session = randomUUID()
    const config = await readSettings()
    return { ...state, session, dicom: { configured: !!config?.executable, settings: config?.settings || null } }
  })
  register('folder', async () => {
    const result = await dialog.showOpenDialog(getWindow(), { title: 'DentalCloud — X-ray export folder', properties: ['openDirectory'] })
    if (result.canceled) return receiver.snapshot()
    return receiver.choose(scope, result.filePaths[0])
  })
  register('scan', () => receiver.scan(scope))
  register('read', input => receiver.read(scope, input.id, input.patientId))
  register('claim', input => receiver.claim(scope, input.id, input.patientId))
  register('finish', input => receiver.finish(scope, input.id, input.patientId))
  register('ignore', input => receiver.finish(scope, input.id, null, true))
  register('dicom-runtime', async () => {
    const result = await dialog.showOpenDialog(getWindow(), { title: 'DentalCloud — Select installed Orthanc executable', properties: ['openFile'], ...(process.platform === 'win32' ? { filters: [{ name: 'Orthanc', extensions: ['exe'] }] } : {}) })
    if (result.canceled) return { canceled: true }
    const executable = result.filePaths[0]
    if (!/^orthanc(?:\.exe)?$/i.test(path.basename(executable))) throw Error('dicom_runtime_missing')
    await encryptedStore.save(settingsKey(), { ...await readSettings(), executable })
    return { configured: true }
  })
  register('dicom-start', async input => {
    const config = await readSettings()
    if (!config?.executable) throw Error('dicom_runtime_missing')
    const result = await dicom.start(scope, config.executable, input.settings)
    await encryptedStore.save(settingsKey(), { ...config, settings: result.settings })
    return result
  })
  register('dicom-preview', input => dicom.preview(input.id,input.frame))
  register('dicom-studies', input => dicom.studies(input.cursor))
  register('dicom-plan', input => dicom.planStudy(input.id,input.snapshot,input.patientId))
  register('dicom-prepare', input => dicom.prepareInstance(input.studyId,input.snapshot,input.patientId,input.id))
  register('dicom-chunk', input => dicom.chunk(input.studyId,input.snapshot,input.patientId,input.id,input.index))
  register('dicom-checkpoint', input => dicom.checkpoint(input.studyId,input.snapshot,input.patientId,input.key,input.sha256))
  register('dicom-finish-study', input => dicom.finishStudy(input.id,input.snapshot,input.patientId))
  register('dicom-verify-study', input => dicom.verifyStudy(input.id,input.snapshot,input.patientId))
  register('dicom-release', input => dicom.releaseInstance(input.id))
  register('dicom-stop', async () => { await dicom.stop(); return dicom.status() })
  register('export-open',()=>exporter.open())
  register('export-append',input=>exporter.append(input.token,input.sequence,input.bytes))
  register('export-finish',input=>exporter.finish(input.token))
  register('export-abort',input=>exporter.abort(input.token))
  register('close', async () => { await dicom.stop(); session = null; scope = null; return { ok: true } })
}
module.exports = { installXrayIPC, trustedSender }
