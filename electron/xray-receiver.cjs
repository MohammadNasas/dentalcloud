// File-export bridge. No DICOM listener, cloud credentials or arbitrary path IPC.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const MAX_BYTES = 10 * 1024 * 1024
const MAX_FILES = 3000
const MAX_PENDING = 100
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const fingerprint = s => `${s.size}:${s.mtimeMs}:${s.ino}`
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value)
function completeImage(bytes, type) {
  if (type === 'image/jpeg') return bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217
  if (type === 'image/png') return bytes.length >= 45 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.subarray(-12,-4).equals(Buffer.from([0,0,0,0,73,69,78,68]))
  return type === 'image/webp' && bytes.length >= 20 && bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length
}

class XrayReceiver {
  constructor({ load, save, now = Date.now, stableMs = 4000 }) {
    this.load = load; this.save = save; this.now = now; this.stableMs = stableMs
    this.scope = null; this.state = null; this.observed = new Map()
  }
  async activate(scope) {
    if (!scope || !validId(scope.clinicId) || !validId(scope.userId)) throw Error('invalid_scope')
    const key = `${scope.clinicId}:${scope.userId}`
    if (key !== this.scope) {
      this.state = await this.load(key) || { version: 1, folder: null, seen: {}, pending: [], completed: {} }
      this.scope = key; this.observed.clear()
    }
    return this.snapshot()
  }
  check(scope) {
    if (!scope || `${scope.clinicId}:${scope.userId}` !== this.scope || !this.state) throw Error('scope_changed')
  }
  async persist() { await this.save(this.scope, this.state) }
  snapshot(extra = {}) {
    return { folder: this.state?.folder || null, pending: (this.state?.pending || []).map(({ id, name, size, receivedAt, patientId }) => ({ id, name, size, receivedAt, patientId })), ...extra }
  }
  async enumerate(folder) {
    if (await fs.realpath(folder) !== folder) throw Error('folder_changed')
    const files = []; let entries = 0
    const walk = async (dir, depth) => {
      for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        if (++entries > MAX_FILES) throw Error('folder_too_large')
        const full = path.join(dir, item.name)
        if (item.isSymbolicLink()) continue
        if (item.isDirectory()) { if (depth < 4) await walk(full, depth + 1); continue }
        if (!item.isFile()) continue
        const stat = await fs.lstat(full)
        if (stat.isFile() && !stat.isSymbolicLink()) files.push({ relative: path.relative(folder, full), stat })
      }
    }
    await walk(folder, 0)
    return files
  }
  async choose(scope, folder) {
    this.check(scope)
    if (this.state.pending.length) throw Error('pending_files')
    const root = await fs.realpath(folder)
    const files = await this.enumerate(root)
    // Selecting a new folder never imports historical images automatically.
    const seen = Object.fromEntries(files.map(f => [f.relative, fingerprint(f.stat)]))
    this.state = { ...this.state, folder: root, seen }
    this.observed.clear(); await this.persist()
    return this.snapshot()
  }
  async readFile(relative) {
    const root = this.state.folder
    if (!root || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) throw Error('file_unavailable')
    if (await fs.realpath(root) !== root) throw Error('folder_changed')
    const full = path.join(root, relative)
    if (await fs.realpath(full) !== full) throw Error('file_unavailable')
    const before = await fs.lstat(full)
    if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > MAX_BYTES) throw Error('file_unavailable')
    const handle = await fs.open(full, 'r')
    try {
      const stat = await handle.stat()
      if (stat.ino !== before.ino || stat.dev !== before.dev || fingerprint(stat) !== fingerprint(before)) throw Error('file_changed')
      if (await fs.realpath(full) !== full) throw Error('file_unavailable')
      const current = await fs.lstat(full)
      if (current.isSymbolicLink() || current.ino !== stat.ino || current.dev !== stat.dev) throw Error('file_changed')
      // Bounded read even if the export grows while the handle is open.
      const bytes = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        const result = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!result.bytesRead) throw Error('file_changed')
        offset += result.bytesRead
      }
      if (fingerprint(await handle.stat()) !== fingerprint(stat)) throw Error('file_changed')
      return { bytes, stamp: fingerprint(stat) }
    } finally { await handle.close() }
  }
  async scan(scope) {
    this.check(scope)
    if (!this.state.folder) return this.snapshot()
    const files = await this.enumerate(this.state.folder)
    const current = new Set(files.map(f => f.relative))
    let unsupported = 0, oversized = 0, waiting = 0, dirty = false
    for (const key of Object.keys(this.state.seen)) if (!current.has(key)) { delete this.state.seen[key]; dirty = true }
    for (const key of this.observed.keys()) if (!current.has(key)) this.observed.delete(key)
    for (const { relative, stat } of files) {
      const stamp = fingerprint(stat)
      if (this.state.seen[relative] === stamp) continue
      const type = TYPES[path.extname(relative).toLowerCase()]
      if (!type) { unsupported++; continue }
      if (stat.size > MAX_BYTES) { oversized++; continue }
      const observation = this.observed.get(relative)
      if (!observation || observation.stamp !== stamp) { this.observed.set(relative, { stamp, since: this.now() }); waiting++; continue }
      if (!stat.size || this.now() - observation.since < this.stableMs || this.now() - stat.mtimeMs < this.stableMs) { waiting++; continue }
      if (this.state.pending.length >= MAX_PENDING) continue
      try {
        const { bytes, stamp: readStamp } = await this.readFile(relative)
        if (readStamp !== stamp || !completeImage(bytes, type)) { waiting++; continue }
        const id = digest(bytes)
        if (!this.state.completed[id] && !this.state.pending.some(p => p.id === id)) {
          this.state.pending.push({ id, name: path.basename(relative), relative, type, size: bytes.length, stamp, receivedAt: new Date(this.now()).toISOString() })
        }
        this.state.seen[relative] = stamp; this.observed.delete(relative); dirty = true
      } catch { waiting++ }
    }
    if (dirty) await this.persist()
    return this.snapshot({ unsupported, oversized, waiting, full: this.state.pending.length >= MAX_PENDING })
  }
  async read(scope, id, patientId) {
    this.check(scope)
    const item = this.state.pending.find(p => p.id === id)
    if (!item) throw Error('file_unavailable')
    if (!validId(patientId) || (item.patientId && item.patientId !== patientId)) throw Error('different_patient')
    const { bytes } = await this.readFile(item.relative)
    if (digest(bytes) !== id || !completeImage(bytes, item.type)) throw Error('file_changed')
    return { id, name: item.name, type: item.type, dataUrl: `data:${item.type};base64,${bytes.toString('base64')}` }
  }
  async claim(scope, id, patientId) {
    await this.read(scope, id, patientId)
    const item = this.state.pending.find(p => p.id === id)
    item.patientId = patientId
    await this.persist()
    return { ok: true }
  }
  async finish(scope, id, patientId, ignored = false) {
    this.check(scope)
    const item = this.state.pending.find(p => p.id === id)
    if (!item) return this.snapshot()
    if (!ignored && (!item.patientId || item.patientId !== patientId)) throw Error('different_patient')
    this.state.completed[id] = { at: new Date(this.now()).toISOString(), ignored }
    this.state.pending = this.state.pending.filter(p => p.id !== id)
    await this.persist()
    return this.snapshot()
  }
}
module.exports = { XrayReceiver, MAX_BYTES, completeImage, digest }
