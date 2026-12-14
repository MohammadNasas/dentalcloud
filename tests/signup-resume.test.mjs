import test from 'node:test'
import assert from 'node:assert/strict'
import { signupPlan, rememberSignup, resumeSignup, clearSignup } from '../src/lib/signupResume.js'
import { preferredPlan } from '../src/lib/subscriptionPlans.js'

test('default registration is annual Pro and pricing links keep their intended plan', () => {
  for (const key of [null, '', 'unknown', '__proto__', 'constructor']) assert.equal(signupPlan(key), 'pro')
  for (const key of ['student','pro','pro_monthly']) assert.equal(signupPlan(key), key)
})

test('registration resumes in this tab only, without password, OTP or tokens', t => {
  const items = new Map()
  globalThis.sessionStorage = {
    setItem: (k,v) => items.set(k,v), getItem: k => items.get(k), removeItem: k => items.delete(k),
  }
  t.after(() => { delete globalThis.sessionStorage })
  const payload = { clinicName:'Test', doctorName:'QA', email:'qa@example.invalid', specialty:'General', password:'never', otpCode:'never', access_token:'never', refresh_token:'never' }
  for (const billingPlan of ['pro','pro_monthly','student']) {
    const entry = rememberSignup({ ...payload, billingPlan }, 100)
    assert.doesNotMatch([...items.values()][0], /never|password|token|otp/i)
    assert.deepEqual(resumeSignup(101), entry)
    assert.equal(preferredPlan(entry.pending, {user_metadata:{billingPlan}}),billingPlan)
    assert.equal(resumeSignup(entry.expires), null)
    assert.equal(items.size,0)
  }
  rememberSignup(payload)
  clearSignup()
  assert.equal(resumeSignup(),null)
  rememberSignup(payload)
  const key = [...items.keys()][0]
  items.set(key,'not json')
  assert.equal(resumeSignup(),null)
  assert.equal(items.size,0)
  globalThis.sessionStorage = null
  assert.equal(rememberSignup(payload).pending.doctorName, 'QA')
  assert.equal(resumeSignup(), null)
})
