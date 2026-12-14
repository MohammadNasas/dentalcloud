import { passwordResetRedirect } from './routing'
import { isStudentEmail } from './studentEmail.js'
// ──────────────────────────────────────────────────────────────────────────
//  Backend adapter. One interface, two implementations:
//   • localBackend   — explicit developer demo only (localStorage).
//   • cloudBackend   — Supabase: shared online accounts, web + desktop sync.
//  Production fails closed when Supabase is missing so patient records are
//  never silently written to the device instead of the signed-in account.
//
//  Interface (all async):
//    restore()                      -> { user, clinic } | null
//    signIn(identifier, password)   -> { ok, error? }
//    signUp({...})                  -> { ok, error?, message? }
//    signOut()
//    bootstrap(clinicId)            -> { clinic, doctors, patients, toothRecords,
//                                        appointments, payments, suggestions }
//    save(table, obj)               -> obj           (insert or update by id)
//    remove(table, id)
//    saveClinic(clinicObj)
//    genId()                        -> new id (uuid in cloud)
// ──────────────────────────────────────────────────────────────────────────
import { isCloud, supabase } from './supabaseClient'
import { signupDetails } from './signupResume.js'
import { numberLocalPatient } from './patientNumbers.js'
import { createCloudWrites } from './cloudWrites.js'
import { profileRPC, staffBootstrap, profileTables } from './clinicProfiles'
import { loadOwnerClinic } from './clinicBootstrap.js'
import {
  getOrInitDB, saveDB, genId as localGenId, hashPassword, DOCTOR_COLORS,
} from './db'

// logical table -> local db collection name
const LOCAL = {
  expenses: 'expenses',
  patients: 'patients', toothRecords: 'toothRecords', appointments: 'appointments',
  payments: 'payments', suggestions: 'suggestions', doctors: 'users', lab_orders: 'labOrders',
}

function newClinic(clinicName, tier, paid = false) {
  return {
    name: clinicName, nameAr: clinicName, tier, paid,
    createdAt: new Date().toISOString(), prices: [],
    settings: { currency: 'JOD', appointmentReminders: true, logo: null },
    customInstructions: {},
    labs: [],
  }
}
function newDoctor(name, email, specialty) {
  return {
    email, name, nameAr: name, role: 'admin', color: DOCTOR_COLORS[0],
    specialty: specialty || '', isOwner: true,
  }
}

// ── LOCAL ──────────────────────────────────────────────────────────────────
const localBackend = {
  mode: 'local',
  genId: localGenId,

  async restore() {
    const db = getOrInitDB()
    const uid = db.session.currentUserId
    if (!uid) return null
    const user = db.users.find((u) => u.id === uid)
    if (!user) return null
    const clinic = db.clinics.find((c) => c.id === user.clinicId)
    return { user, clinic }
  },

  async signIn(identifier, password) {
    const db = getOrInitDB()
    const id = identifier.trim().toLowerCase()
    const u = db.users.find(
      (x) => (x.username || '').toLowerCase() === id || (x.email || '').toLowerCase() === id
    )
    if (!u || u.passwordHash !== hashPassword(password)) return { ok: false, error: 'wrongCreds' }
    db.session.currentUserId = u.id
    saveDB(db)
    return { ok: true }
  },

  async signUp({ clinicName, doctorName, email, password, specialty, tier = 'student' }) {
    const db = getOrInitDB()
    const ident = (email || '').trim().toLowerCase()
    if (db.users.some((u) => (u.email || '').toLowerCase() === ident || (u.username || '').toLowerCase() === ident))
      return { ok: false, error: 'userExists' }
    const clinicId = localGenId('clinic')
    const userId = localGenId('user')
    const clinic = { id: clinicId, ...newClinic(clinicName, tier, true) } // local mode = no payment
    const user = {
      id: userId, clinicId, username: email, ...newDoctor(doctorName, email, specialty),
      passwordHash: hashPassword(password),
    }
    db.clinics.push(clinic)
    db.users.push(user)
    db.session.currentUserId = userId
    saveDB(db)
    return { ok: true }
  },

  async signOut() {
    const db = getOrInitDB()
    db.session.currentUserId = null
    saveDB(db)
  },

  async bootstrap(clinicId) {
    const db = getOrInitDB()
    const f = (arr) => arr.filter((x) => x.clinicId === clinicId)
    if (!db.labOrders) db.labOrders = []
    if (!db.expenses) db.expenses = []
    return {
      clinic: db.clinics.find((c) => c.id === clinicId),
      doctors: f(db.users), patients: f(db.patients), toothRecords: f(db.toothRecords),
      appointments: f(db.appointments), payments: f(db.payments), suggestions: f(db.suggestions),
      labOrders: f(db.labOrders),
      expenses: f(db.expenses),
    }
  },

  async save(table, obj) {
    const db = getOrInitDB()
    const col = LOCAL[table]
    if (table === 'expenses' && !db.expenses) db.expenses = []
    if (table === 'patients') obj = numberLocalPatient(db, obj)
    const i = db[col].findIndex((x) => x.id === obj.id)
    if (i >= 0) db[col][i] = obj
    else db[col].push(obj)
    if (!saveDB(db)) throw new Error('Could not save on this device')
    return obj
  },

  async importPatients(patients) {
    if (!patients.length || patients.length > 500 || patients.some(p => p.clinicId !== patients[0].clinicId)) throw new Error('invalidBatch')
    const db = getOrInitDB()
    const ids = new Set(db.patients.map(p => p.id))
    const inserted = []
    for (const patient of patients) {
      if (ids.has(patient.id)) continue
      const saved = numberLocalPatient(db, patient)
      ids.add(saved.id)
      inserted.push(saved)
      db.patients.push(saved)
    }
    if (!saveDB(db)) throw new Error('Could not save on this device')
    return { inserted, skipped: patients.length - inserted.length }
  },

  async remove(table, id) {
    const db = getOrInitDB()
    const col = LOCAL[table]
    db[col] = db[col].filter((x) => x.id !== id)
    if (table === 'patients') {
      db.toothRecords = db.toothRecords.filter((t) => t.patientId !== id)
      db.appointments = db.appointments.filter((a) => a.patientId !== id)
      db.payments = db.payments.filter((p) => p.patientId !== id)
        db.labOrders = (db.labOrders || []).filter((p) => p.patientId !== id)
    }
    if (!saveDB(db)) throw new Error('Could not save on this device')
    return true
  },

  async saveClinic(clinic) {
    const db = getOrInitDB()
    const i = db.clinics.findIndex((c) => c.id === clinic.id)
    if (i >= 0) db.clinics[i] = clinic
    if (!saveDB(db)) throw new Error('Could not save on this device')
    return clinic
  },

  async resetPassword() { return { ok: false, error: 'localMode' } },
  async updatePassword() { return { ok: false, error: 'localMode' } },
  async verifyOtp() { return { ok: true } },
  async resendOtp() { return { ok: true } },
  onAuthEvent() { return { data: { subscription: { unsubscribe() {} } } } },
}

// ── CLOUD (Supabase) ─────────────────────────────────────────────────────
async function loadMe(uid) {
  return profileRPC('clinic_profile_context')
}

// Creates the clinic + owner-doctor rows for a freshly-authenticated user.
async function createClinicForUser(uid, { clinicName, doctorName, email, specialty, tier = 'student' }) {
  const clinicId = crypto.randomUUID ? crypto.randomUUID() : localGenId()
  const clinicObj = { id: clinicId, ...newClinic(clinicName, tier) }
  const doctorObj = { id: uid, clinicId, ...newDoctor(doctorName, email, specialty) }
  let r = await supabase.from('clinics').insert({ id: clinicId, owner_id: uid, data: clinicObj })
  if (r.error) return r.error.message?.includes('student_email_required')
    ? { ok: false, error: 'studentEmailRequired' }
    : { ok: false, error: 'dbError', message: r.error.message }
  r = await supabase.from('doctors').insert({ id: uid, clinic_id: clinicId, data: doctorObj })
  if (r.error) return { ok: false, error: 'dbError', message: r.error.message }
  return { ok: true }
}

const cloudBackend = {
  mode: 'cloud',
  genId: () => (crypto.randomUUID ? crypto.randomUUID() : localGenId()),

  async restore() {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) return null
    const me = await loadMe(session.user.id)
    if (me) { me.user.user_metadata = session.user.user_metadata; me.user.email = session.user.email }
    return me
  },

  async signIn(email, password) {
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    if (error) return { ok: false, error: 'wrongCreds' }
    return { ok: true }
  },

  async signUp(payload) {
    const email = (payload.email || '').trim()
    if ((payload.tier || 'student') === 'student' && !isStudentEmail(email))
      return { ok: false, error: 'studentEmailRequired' }
    const { data, error } = await supabase.auth.signUp({ email, password: payload.password, options: { data: { billingPlan: payload.billingPlan || payload.tier } } })
    if (error) {
      const msg = error.message || ''
      if (/registered|exists/i.test(msg)) return { ok: false, error: 'userExists' }
      return { ok: false, error: 'signupFailed', message: msg }
    }
    // Supabase returns an empty identities array when the email already exists.
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0)
      return { ok: false, error: 'userExists' }

    if (data.session) {
      // Email confirmation is OFF → create the clinic immediately.
      return await createClinicForUser(data.user.id, { ...payload, email })
    }
    // Email confirmation is ON → ask for the code, create clinic after verifying.
    return { ok: false, needsOtp: true, email, pending: signupDetails({ ...payload, email }) }
  },

  // Verify the emailed signup code, then create the clinic.
  async verifyOtp(email, token, pending) {
    const { data, error } = await supabase.auth.verifyOtp({ email: email.trim(), token: token.trim(), type: 'signup' })
    if (error || !data.session) return { ok: false, error: 'wrongCode', message: error?.message }
    return await createClinicForUser(data.user.id, pending)
  },
  async resendOtp(email) {
    const { error } = await supabase.auth.resend({ type: 'signup', email: email.trim() })
    return { ok: !error, error: error?.message }
  },

  async signOut() {
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    if (error) throw error
  },

  async sharedAppointments() {
    const result = []; let after = null
    do {
      const page = await profileRPC('clinic_profile_rows', { p_table: 'appointments', p_after: after })
      result.push(...page.rows); after = page.next
    } while (after)
    return result
  },

  async bootstrap(clinicId, restoredContext) {
    // Reuse only this restore's server response, never a cached profile/session.
    const context = restoredContext || await profileRPC('clinic_profile_context')
    if (!context || context.clinic.id !== clinicId) throw new Error('Profile unavailable')
    if (context.user.staffProfile) return staffBootstrap(context.clinic)
    return loadOwnerClinic(supabase, context.clinic)
  },

  ...createCloudWrites(supabase),

  async save(table, obj) {
    const context = await profileRPC('clinic_profile_context')
    if (!context) throw new Error('Profile unavailable')
    if (!context.user.staffProfile) return createCloudWrites(supabase).save(table, obj)
    if (!profileTables[table]) throw new Error('Owner access required')
    return profileRPC('clinic_profile_save', { p_table: profileTables[table], p_data: obj })
  },

  async remove(table, id) {
    const context = await profileRPC('clinic_profile_context')
    if (!context) throw new Error('Profile unavailable')
    if (!context.user.staffProfile) return createCloudWrites(supabase).remove(table, id)
    if (!profileTables[table]) throw new Error('Owner access required')
    return profileRPC('clinic_profile_delete', { p_table: profileTables[table], p_id: id })
  },
  async importPatients(patients) {
    const context = await profileRPC('clinic_profile_context')
    if (!context) throw new Error('Profile unavailable')
    return context.user.staffProfile ? profileRPC('clinic_profile_import', { p_patients: patients }) : createCloudWrites(supabase).importPatients(patients)
  },
  async saveClinic(clinic, patch) {
    const context = await profileRPC('clinic_profile_context')
    if (!context) throw new Error('Profile unavailable')
    return context.user.staffProfile ? profileRPC('clinic_profile_update_clinic', { p_patch: patch }) : createCloudWrites(supabase).saveClinic(clinic)
  },

  // Sends a reset link to the account's registered email (identity = inbox).
  async resetPassword(email) {
    const redirectTo = passwordResetRedirect(window.location)
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo })
    return { ok: !error, error: error?.message }
  },
  // Called on the recovery screen to set the new password.
  async updatePassword(newPassword) {
    const { error } = await supabase.auth.updateUser({ password: newPassword })
    return { ok: !error, error: error?.message }
  },
  onAuthEvent(cb) {
    return supabase.auth.onAuthStateChange((event, session) => cb(event, session))
  },
}

const cloudRequiredBackend = {
  mode: 'cloud-required',
  genId: localGenId,
  async restore() { return null },
  async signIn() { return { ok: false, error: 'cloudRequired' } },
  async signUp() { return { ok: false, error: 'cloudRequired' } },
  async signOut() {},
  async bootstrap() { return { clinic: null, doctors: [], patients: [], toothRecords: [], appointments: [], payments: [], suggestions: [], labOrders: [] } },
  async save() { throw new Error('Cloud storage is not configured') },
  async remove() { throw new Error('Cloud storage is not configured') },
  async saveClinic() { throw new Error('Cloud storage is not configured') },
  async resetPassword() { return { ok: false, error: 'cloudRequired' } },
  async updatePassword() { return { ok: false, error: 'cloudRequired' } },
  async verifyOtp() { return { ok: false, error: 'cloudRequired' } },
  async resendOtp() { return { ok: false, error: 'cloudRequired' } },
  onAuthEvent() { return { data: { subscription: { unsubscribe() {} } } } },
}

// Device-only persistence must be opted into explicitly for developer demos.
// Normal web and desktop builds require Supabase and therefore account storage.
const allowLocalMode = import.meta.env.DEV && import.meta.env.VITE_ENABLE_LOCAL_MODE === 'true'
export const backend = isCloud ? cloudBackend : (allowLocalMode ? localBackend : cloudRequiredBackend)
export const backendMode = backend.mode
