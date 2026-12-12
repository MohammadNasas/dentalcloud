import test from 'node:test'
import assert from 'node:assert/strict'
import { requiresInitialSubscription, paidEntitlementPatch } from '../src/lib/entitlement.js'
import { trialEnd } from '../src/lib/subscriptionPlans.js'

const now = Date.parse('2026-10-03T12:00:00Z')

test('a designated manual month goes directly to payment at expiry, until the first payment', () => {
  const start = '2026-12-20T17:41:02.937+00:00'
  const clinic = {
    tier: 'pro', paid: false, manualTrialPaywall: true,
    trialUsedAt: start, trialStartedAt: start, trialEndsAt: trialEnd(start, 'pro'),
  }
  const end = Date.parse('2027-01-20T17:41:02.937Z')
  assert.equal(requiresInitialSubscription(clinic, end - 1), false)
  assert.equal(requiresInitialSubscription(clinic, end), true)
  assert.equal(requiresInitialSubscription({ ...clinic, manualTrialPaywall: false }, end), false)
  const pending = { ...clinic, subscriptionProvider: 'paypal', subscriptionStatus: 'ACTIVE', paypalSubscriptionId: 'I-PENDING' }
  assert.equal(requiresInitialSubscription(pending, end + 1), true)
  const payment = { id: 'SALE', amount: 7, currency: 'USD', time: new Date(end + 1000).toISOString(), planId: 'pro_monthly' }
  const paid = { ...pending, ...paidEntitlementPatch(pending, payment, end + 1000) }
  assert.equal(requiresInitialSubscription(paid, end + 1000), false)
  assert.equal(requiresInitialSubscription(paid, Date.parse(paid.paidThrough)), false)
})

test('new Pro accounts must activate even after an abandoned or unverified checkout', () => {
  for (const extra of [{}, { paypalSubscriptionId: 'I-PENDING', subscriptionStatus: 'APPROVAL_PENDING' },
    { paypalSubscriptionId: 'I-ACTIVE', subscriptionStatus: 'ACTIVE' },
    { trialStartedAt: 'invalid', trialEndsAt: 'invalid' }]) {
    assert.equal(requiresInitialSubscription({ tier: 'pro', paid: false, ...extra }, now), true)
  }
  assert.equal(requiresInitialSubscription({ tier: 'economy', paid: false }, now), true)
})

test('student, active trial and verified paid accounts enter normally', () => {
  assert.equal(requiresInitialSubscription({ tier: 'student', paid: false }, now), false)
  assert.equal(requiresInitialSubscription({ tier: 'pro', trialEndsAt: '2026-11-01' }, now), false)
  const paid = paidEntitlementPatch({}, {
    id: 'SALE-50', amount: 50, currency: 'USD', time: '2026-10-01T12:00:00Z',
  }, now)
  assert.equal(requiresInitialSubscription({ tier: 'pro', subscriptionProvider: 'paypal', ...paid }, now), false)
  assert.equal(requiresInitialSubscription({ tier: 'pro', paid: true }, now), false)
})

test('previous trial and paid subscribers keep the workspace for read/export after expiry', () => {
  for (const history of [{ trialStartedAt: '2026-08-01', trialEndsAt: '2026-09-01' },
    { trialUsedAt: '2026-08-01' }, { trialEndsAt: '2026-09-01' },
    { paidAt: '2025-01-01', paidThrough: '2026-01-01' },
    { subscriptionLastPaidAt: '2025-01-01' }, { paidThrough: '2026-01-01' }]) {
    assert.equal(requiresInitialSubscription({ tier: 'pro', paid: false, ...history }, now), false)
  }
})
