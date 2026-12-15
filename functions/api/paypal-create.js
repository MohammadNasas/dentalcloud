// Starts a free trial checkout, resumes or replaces an unapproved trial,
// or starts a paid subscription when the customer explicitly chooses it.
// Route: POST /api/paypal-create
// Env vars: PAYPAL_CLIENT_ID, PAYPAL_SECRET, SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY, PAYPAL_BASE (optional), SITE_URL (optional)
// Optional: PAYPAL_PRODUCT_ID, PAYPAL_PRO_TRIAL_PLAN_ID, PAYPAL_PRO_PAID_PLAN_ID
import { hasVerifiedPaidAccess } from '../../src/lib/entitlement.js'
import { SUBSCRIPTION_PLANS, subscriptionPlan } from '../../src/lib/subscriptionPlans.js'
const PRICES = Object.fromEntries(Object.values(SUBSCRIPTION_PLANS).map(p => [p.id, p.price]))
const LABELS = { pro: 'Pro Annual', pro_monthly: 'Pro Monthly' }

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  })

export const onRequestOptions = () =>
  new Response('', {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    },
  })

const authHeader = (id, secret) => 'Basic ' + btoa(`${id}:${secret}`)
const requestId = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

async function token(base, id, secret) {
  const r = await fetch(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: authHeader(id, secret), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  })
  return r.json()
}

async function paypalJson(url, accessToken, body, prefix, idempotencyKey) {
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Prefer: 'return=representation',
      'PayPal-Request-Id': idempotencyKey || requestId(prefix),
    },
    body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) {
    const err = new Error(data.message || data.name || 'paypal_request_failed')
    err.details = data.details
    err.status = r.status
    throw err
  }
  return data
}

async function createProduct(base, accessToken) {
  return paypalJson(`${base}/v1/catalogs/products`, accessToken, {
    name: 'DentalCloud',
    description: 'DentalCloud dental clinic management subscription',
    type: 'SERVICE',
    category: 'SOFTWARE',
  }, 'dc-product')
}

async function createTrialPlan(base, accessToken, { productId, tier, amount }) {
  return paypalJson(`${base}/v1/billing/plans`, accessToken, {
    product_id: productId,
    name: `DentalCloud ${LABELS[tier]} - ${tier === 'pro_monthly' ? '3 days' : '1 month'} free trial`,
    description: `${tier === 'pro_monthly' ? '3 days' : '1 month'} free, then $${amount}/${subscriptionPlan(tier).period}.`,
    status: 'ACTIVE',
    billing_cycles: [
      {
        frequency: { interval_unit: subscriptionPlan(tier).trialUnit, interval_count: subscriptionPlan(tier).trialCount },
        tenure_type: 'TRIAL',
        sequence: 1,
        total_cycles: 1,
        pricing_scheme: { fixed_price: { currency_code: 'USD', value: '0' } },
      },
      {
        frequency: { interval_unit: subscriptionPlan(tier).interval, interval_count: 1 },
        tenure_type: 'REGULAR',
        sequence: 2,
        total_cycles: 0,
        pricing_scheme: { fixed_price: { currency_code: 'USD', value: amount.toFixed(2) } },
      },
    ],
    payment_preferences: {
      auto_bill_outstanding: true,
      setup_fee_failure_action: 'CANCEL',
      payment_failure_threshold: 1,
    },
  }, `dc-plan-${tier}`)
}

async function createPaidPlan(base, accessToken, { productId, tier, amount }) {
  return paypalJson(`${base}/v1/billing/plans`, accessToken, {
    product_id: productId,
    name: `DentalCloud ${LABELS[tier]} - recurring subscription`,
    description: `$${amount} charged now, then every ${subscriptionPlan(tier).period}. No free trial.`,
    status: 'ACTIVE',
    billing_cycles: [{
      frequency: { interval_unit: subscriptionPlan(tier).interval, interval_count: 1 },
      tenure_type: 'REGULAR',
      sequence: 1,
      total_cycles: 0,
      pricing_scheme: { fixed_price: { currency_code: 'USD', value: amount.toFixed(2) } },
    }],
    payment_preferences: {
      auto_bill_outstanding: true,
      setup_fee_failure_action: 'CANCEL',
      payment_failure_threshold: 1,
    },
  }, `dc-paid-plan-${tier}`)
}

async function updatePlanPrice(base, accessToken, planId, amount, sequence) {
  await paypalJson(`${base}/v1/billing/plans/${encodeURIComponent(planId)}/update-pricing-schemes`, accessToken, {
    pricing_schemes: [{
      billing_cycle_sequence: sequence,
      pricing_scheme: { fixed_price: { currency_code: 'USD', value: amount.toFixed(2) } },
    }],
  }, `dc-plan-price-${planId}`)
}

async function ensurePlanId(env, base, accessToken, tier, amount, checkoutMode) {
  const isPaid = checkoutMode === 'paid'
  const explicit = isPaid
    ? env[`PAYPAL_${tier.toUpperCase()}_PAID_PLAN_ID`]
    : env[`PAYPAL_${tier.toUpperCase()}_TRIAL_PLAN_ID`] || env[`PAYPAL_PLAN_${tier.toUpperCase()}`]
  if (explicit) {
    const response = await fetch(`${base}/v1/billing/plans/${encodeURIComponent(explicit)}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    })
    if (!response.ok) throw new Error('plan_lookup_failed')
    const configured = await response.json()
    const regular = configured.billing_cycles?.find(c => c.tenure_type === 'REGULAR')
    const trial = configured.billing_cycles?.filter(c => c.tenure_type === 'TRIAL') || []
    const expected = subscriptionPlan(tier)
    if (regular?.frequency?.interval_unit !== expected.interval || regular?.frequency?.interval_count !== 1
      || (isPaid ? trial.length !== 0 : trial.length !== 1
        || trial[0].frequency?.interval_unit !== expected.trialUnit
        || trial[0].frequency?.interval_count !== expected.trialCount || trial[0].total_cycles !== 1))
      throw new Error('plan_billing_cycle_mismatch')
    // Keep the PayPal approval screen and every existing subscriber on this
    // plan aligned with the public price before starting a new subscription.
    await updatePlanPrice(base, accessToken, explicit, amount, isPaid ? 1 : 2)
    return explicit
  }
  const productId = env.PAYPAL_PRODUCT_ID || (await createProduct(base, accessToken)).id
  const plan = isPaid
    ? await createPaidPlan(base, accessToken, { productId, tier, amount })
    : await createTrialPlan(base, accessToken, { productId, tier, amount })
  return plan.id
}

const normalizeEmail = (email) => String(email || '').trim().toLowerCase()

async function authenticatedUser(supaUrl, serviceKey, request) {
  const authorization = request.headers.get('authorization') || ''
  if (!/^Bearer\s+.+/i.test(authorization)) return null
  const r = await fetch(`${supaUrl}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: authorization },
  })
  if (!r.ok) return null
  const user = await r.json().catch(() => null)
  const email = normalizeEmail(user?.email)
  return user?.id && email ? { id: user.id, email } : null
}

async function loadClinic(supaUrl, headers, clinicId) {
  const url = new URL(`${supaUrl}/rest/v1/clinics`)
  url.searchParams.set('select', 'id,data')
  url.searchParams.set('id', `eq.${clinicId}`)
  const r = await fetch(url, { headers })
  const rows = await r.json().catch(() => [])
  return r.ok && Array.isArray(rows) ? rows[0] || null : null
}

async function userOwnsClinic(supaUrl, headers, userId, clinicId) {
  const url = new URL(`${supaUrl}/rest/v1/clinics`)
  url.searchParams.set('select', 'id')
  url.searchParams.set('owner_id', `eq.${userId}`)
  url.searchParams.set('id', `eq.${clinicId}`)
  const r = await fetch(url, { headers })
  const rows = await r.json().catch(() => [])
  return r.ok && Array.isArray(rows) && rows.length > 0
}

// The unique email primary key makes this reservation atomic even if the user
// double-clicks or opens checkout in two browser tabs.
async function reserveTrial(supaUrl, headers, { email, userId, clinicId }) {
  const r = await fetch(`${supaUrl}/rest/v1/subscription_trials?on_conflict=email`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify({ email, user_id: userId, clinic_id: clinicId, status: 'pending' }),
  })
  if (!r.ok) throw new Error(`trial_reservation_failed: ${await r.text()}`)
  const rows = await r.json().catch(() => [])
  return Array.isArray(rows) && rows.length === 1
}

async function bindTrialToSubscription(supaUrl, headers, { email, userId, clinicId, subscriptionId, previousId }) {
  const url = new URL(`${supaUrl}/rest/v1/subscription_trials`)
  url.searchParams.set('email', `eq.${email}`)
  url.searchParams.set('user_id', `eq.${userId}`)
  url.searchParams.set('clinic_id', `eq.${clinicId}`)
  url.searchParams.set('status', 'eq.pending')
  // Compare and swap the existing reservation in one DB operation. Never
  // clear the old binding while a replacement is being prepared. An identity
  // claim from capture or a signed activation must also win against a switch.
  url.searchParams.set('paypal_subscription_id', previousId ? `eq.${previousId}` : 'is.null')
  if (previousId) {
    for (const key of ['trial_started_at','trial_ends_at','paypal_payer_id','paypal_email','paypal_payment_token_id'])
      url.searchParams.set(key, 'is.null')
  }
  const r = await fetch(url, {
    method: 'PATCH',
    headers: { ...headers, Prefer: 'return=representation' },
    body: JSON.stringify({ paypal_subscription_id: subscriptionId, updated_at: new Date().toISOString() }),
  })
  if (!r.ok) throw new Error(`trial_binding_failed: ${await r.text()}`)
  const rows = await r.json().catch(() => [])
  return Array.isArray(rows) && rows.length === 1
}

async function releaseUnboundTrial(supaUrl, headers, { email, userId, clinicId }) {
  const url = new URL(`${supaUrl}/rest/v1/subscription_trials`)
  url.searchParams.set('email', `eq.${email}`)
  url.searchParams.set('user_id', `eq.${userId}`)
  url.searchParams.set('clinic_id', `eq.${clinicId}`)
  url.searchParams.set('status', 'eq.pending')
  url.searchParams.set('paypal_subscription_id', 'is.null')
  await fetch(url, { method: 'DELETE', headers })
}

async function pendingTrial(supaUrl, headers, { email, userId, clinicId }) {
  const url = new URL(`${supaUrl}/rest/v1/subscription_trials`)
  url.searchParams.set('select', 'email,user_id,clinic_id,status,paypal_subscription_id,trial_started_at,trial_ends_at,paypal_payer_id,paypal_email,paypal_payment_token_id')
  url.searchParams.set('email', `eq.${email}`)
  const r = await fetch(url, { headers })
  if (!r.ok) throw new Error('trial_lookup_failed')
  const rows = await r.json()
  const trial = Array.isArray(rows) ? rows[0] : null
  if (!trial || trial.user_id !== userId || trial.clinic_id !== clinicId) return null
  return trial
}

async function readSubscription(base, accessToken, subscriptionId) {
  const response = await fetch(`${base}/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  })
  return response.ok ? response.json() : null
}

async function inspectTrial({ base, accessToken, trial, clinicId, tier, siteUrl }) {
  // The email reservation is the creation lock. A simultaneous request must
  // wait, not create another agreement or mark the free month as consumed.
  if (trial.status !== 'pending' || trial.trial_started_at || trial.trial_ends_at)
    return json({ error: 'trial_already_used', requiresPaidCheckout: true }, 409)
  if (!trial.paypal_subscription_id)
    return json({ error: 'checkout_in_progress', retryable: true }, 409)
  const subscriptionId = trial.paypal_subscription_id
  const sub = await readSubscription(base, accessToken, subscriptionId)
  if (!sub) return json({ error: 'checkout_resume_failed', retryable: true }, 503)
  const [referenceClinic, referenceTier, referenceMode, , rootId] = String(sub.custom_id || '').split('--')
  if (sub.id !== subscriptionId || referenceClinic !== clinicId || referenceMode !== 'trial'
    || !Object.hasOwn(PRICES, referenceTier))
    return json({ error: 'subscription_clinic_mismatch' }, 409)
  if (sub.status === 'ACTIVE') {
    // Approval may have succeeded while the original return page was closed.
    // Reuse the authenticated finalize flow; never create/charge a second sub.
    const url = new URL(siteUrl)
    url.searchParams.set('paypal', 'subscription')
    url.searchParams.set('subscription_id', subscriptionId)
    url.searchParams.set('clinic', clinicId)
    url.searchParams.set('tier', referenceTier)
    url.searchParams.set('mode', 'trial')
    return json({ url: url.href, subscriptionId, checkoutMode: 'trial', resumed: true })
  }
  if (sub.status === 'APPROVAL_PENDING') {
    if (trial.paypal_payer_id || trial.paypal_email || trial.paypal_payment_token_id || sub.billing_info?.last_payment)
      return json({ error: 'checkout_in_progress', retryable: true }, 409)
    if (referenceTier !== tier) {
      // Preserve the first subscription id in PayPal's server-created custom
      // reference so a late activation can be tied to this specific switch.
      return { previousId: subscriptionId, rootId: rootId || subscriptionId }
    }
    const approve = sub.links?.find(link => link.rel === 'approve')
    if (!approve?.href) return json({ error: 'checkout_resume_unavailable' }, 409)
    return json({ url: approve.href, subscriptionId, checkoutMode: 'trial', resumed: true })
  }
  // Do not silently replace a cancelled/expired/ambiguous agreement; support
  // must establish that no approval/payment occurred before releasing it.
  return json({ error: sub.status === 'APPROVED' ? 'checkout_in_progress' : 'checkout_resume_unavailable', retryable: sub.status === 'APPROVED' }, 409)
}

import { trackCheckout } from '../_lib/checkoutIssues.js'

async function checkout({ request, env }, actor) {
  const id = env.PAYPAL_CLIENT_ID, secret = env.PAYPAL_SECRET
  if (!id || !secret) return json({ error: 'not_configured' }, 503)
  const supaUrl = env.SUPABASE_URL, serviceKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!supaUrl || !serviceKey) return json({ error: 'supabase_not_configured' }, 503)
  const base = (env.PAYPAL_BASE || 'https://api-m.paypal.com').replace(/\/$/, '')
  const siteUrl = (env.SITE_URL || new URL(request.url).origin).replace(/\/$/, '')

  let payload
  try { payload = await request.json() } catch { return json({ error: 'bad_json' }, 400) }
  const { tier, clinicId } = payload || {}
  const checkoutMode = payload?.checkoutMode === 'paid' ? 'paid' : 'trial'
  if (!subscriptionPlan(tier) || tier === 'economy' || !clinicId) return json({ error: 'bad_request' }, 400)

  let reservation = null
  let paypalSubscriptionId = ''
  let creatingSubscription = false
  try {
    const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' }
    const user = await authenticatedUser(supaUrl, serviceKey, request)
    if (!user) return json({ error: 'unauthorized' }, 401)
    actor.user = user.id
    actor.clinic = clinicId
    if (!await userOwnsClinic(supaUrl, headers, user.id, clinicId)) return json({ error: 'clinic_access_denied' }, 403)

    const clinicRow = await loadClinic(supaUrl, headers, clinicId)
    if (!clinicRow) return json({ error: 'clinic_not_found' }, 404)
    let resumableTrial = null
    if (checkoutMode === 'trial') {
      // Covers all trials created before the permanent email ledger was added.
      if (clinicRow.data?.trialStartedAt || clinicRow.data?.trialUsedAt || clinicRow.data?.paypalSubscriptionId)
        return json({ error: 'trial_already_used', requiresPaidCheckout: true }, 409)
      if (!await reserveTrial(supaUrl, headers, { email: user.email, userId: user.id, clinicId })) {
        resumableTrial = await pendingTrial(supaUrl, headers, { email: user.email, userId: user.id, clinicId })
        if (!resumableTrial) return json({ error: 'trial_already_used', requiresPaidCheckout: true }, 409)
      } else {
        reservation = { email: user.email, userId: user.id, clinicId, headers }
      }
    } else if (hasVerifiedPaidAccess(clinicRow.data) || Date.parse(clinicRow.data?.trialEndsAt) > Date.now()) {
      return json({ error: 'already_paid' }, 409)
    }

    const tok = await token(base, id, secret)
    if (!tok.access_token) {
      if (reservation) await releaseUnboundTrial(supaUrl, headers, reservation)
      return json({ error: 'auth_failed', message: tok.error_description || tok.error }, 400)
    }
    if (checkoutMode === 'paid' && clinicRow.data?.paypalSubscriptionId) {
      const previous = await fetch(`${base}/v1/billing/subscriptions/${encodeURIComponent(clinicRow.data.paypalSubscriptionId)}`, {
        headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/json' },
      })
      if (!previous.ok) return json({ error: 'checkout_resume_failed', retryable: true }, 503)
      const previousSub = await previous.json()
      if (!['CANCELLED', 'EXPIRED'].includes(previousSub.status))
        return json({ error: 'subscription_still_active' }, 409)
    }
    const inspect = () => inspectTrial({ base, accessToken: tok.access_token, trial: resumableTrial, clinicId, tier, siteUrl })
    const switching = resumableTrial ? await inspect() : null
    if (switching instanceof Response) return switching

    const amount = PRICES[tier]
    const planId = await ensurePlanId(env, base, tok.access_token, tier, amount, checkoutMode)
    const reference = `${clinicId}--${tier}--${checkoutMode}--${Date.now()}` + (switching ? `--${switching.rootId}` : '')
    creatingSubscription = true
    const sub = await paypalJson(`${base}/v1/billing/subscriptions`, tok.access_token, {
      plan_id: planId,
      custom_id: reference,
      subscriber: { email_address: user.email },
      application_context: {
        brand_name: 'DentalCloud',
        shipping_preference: 'NO_SHIPPING',
        user_action: 'SUBSCRIBE_NOW',
        return_url: `${siteUrl}/?paypal=subscription&clinic=${encodeURIComponent(clinicId)}&tier=${encodeURIComponent(tier)}&mode=${checkoutMode}`,
        cancel_url: `${siteUrl}/?paypal=cancel`,
      },
    }, `dc-sub-${clinicId}`, switching ? `dc-switch-${switching.previousId}-${tier}` : undefined)

    const approve = (sub.links || []).find((l) => l.rel === 'approve')
    paypalSubscriptionId = sub.id || ''
    if (!paypalSubscriptionId || !approve) {
      // Keep the lock if PayPal may have created an agreement. Releasing after
      // an ambiguous response would permit a duplicate subscription.
      if (reservation && !paypalSubscriptionId) return json({ error: 'checkout_resume_failed', retryable: true }, 503)
      if (reservation && paypalSubscriptionId) await bindTrialToSubscription(supaUrl, headers, { ...reservation, subscriptionId: paypalSubscriptionId })
      return json({ error: 'subscription_failed', message: sub.message, details: sub.details }, 400)
    }
    if (switching) {
      const { previousId, rootId } = switching
      // Some creation responses include only an id, status and approval link.
      const candidate = sub.custom_id ? sub : await readSubscription(base, tok.access_token, sub.id)
      const [owner, plan, mode, , root] = String(candidate?.custom_id || '').split('--')
      if (candidate?.id !== sub.id || candidate.status !== 'APPROVAL_PENDING'
        || owner !== clinicId || plan !== tier || mode !== 'trial' || root !== rootId
        || sub.id === previousId || sub.id === rootId || candidate.billing_info?.last_payment)
        return json({ error: 'checkout_resume_failed', retryable: true }, 503)
      // The customer might have approved the original in another tab while
      // PayPal was preparing the new link. Never expose a losing link.
      const latest = await inspect()
      if (latest instanceof Response) return latest
      if (latest.rootId !== rootId) return json({ error: 'subscription_clinic_mismatch' }, 409)
      const bound = await bindTrialToSubscription(supaUrl, headers, {
        email: user.email, userId: user.id, clinicId, previousId, subscriptionId: sub.id,
      })
      if (!bound) return json({ error: 'checkout_in_progress', retryable: true }, 409)
      return json({ url: approve.href, subscriptionId: sub.id, planId: candidate.plan_id || planId, checkoutMode, switched: true })
    }
    if (reservation && !await bindTrialToSubscription(supaUrl, headers, { ...reservation, subscriptionId: paypalSubscriptionId })) {
      return json({ error: 'checkout_in_progress', retryable: true }, 409)
    }
    return json({ url: approve.href, subscriptionId: sub.id, planId, checkoutMode })
  } catch (e) {
    // A network timeout is not proof PayPal failed to create the agreement.
    // Only release before creation was attempted; a bound checkout is resumable.
    if (reservation && !creatingSubscription) await releaseUnboundTrial(supaUrl, reservation.headers, reservation)
    return json({ error: 'request_failed', message: String(e.message || e), details: e.details }, e.status || 500)
  }
}

export const onRequestPost = trackCheckout('create', checkout)
