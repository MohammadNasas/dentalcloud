const key = 'dentalcloud.signup.v1'
const lifetime = 30 * 60 * 1000

export function signupPlan(value) {
  return ['student', 'pro_monthly', 'pro'].includes(value) ? value : 'pro'
}

// Whitelist on both write and read. Never persist the form, OTP or credentials.
export function signupDetails({ clinicName, doctorName, specialty = '', email, billingPlan, tier }) {
  const plan = signupPlan(billingPlan || tier)
  return { clinicName, doctorName, specialty, email, billingPlan: plan, tier: plan === 'student' ? 'student' : 'pro' }
}

export function clearSignup() {
  try { sessionStorage.removeItem(key) } catch { /* Storage may be unavailable. */ }
}

export function rememberSignup(details, now = Date.now()) {
  const pending = signupDetails(details)
  const entry = { pending, email: pending.email, expires: now + lifetime }
  try { sessionStorage.setItem(key, JSON.stringify(entry)) } catch { /* Continue in memory. */ }
  return entry
}

export function resumeSignup(now = Date.now()) {
  try {
    const entry = JSON.parse(sessionStorage.getItem(key))
    if (!entry) return null
    const { expires } = entry
    const pending = signupDetails(entry.pending)
    if (Number.isFinite(expires) && expires > now && expires <= now + lifetime
      && [pending.email, pending.clinicName, pending.doctorName].every(s => typeof s === 'string' && s.trim())
      && typeof pending.specialty === 'string' && pending.email === entry.email) {
      return { pending, email: pending.email, expires }
    }
  } catch { /* Ignore malformed or unavailable storage. */ }
  clearSignup()
  return null
}
