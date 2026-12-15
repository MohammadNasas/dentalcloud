import { saveSubscription } from '../../src/lib/saveSubscription.js'
import { claimPaypalIdentity, cancelSubscription } from '../_lib/trialIdentity.js'
// Cloudflare Pages Function: PayPal subscription webhooks.
// Route: POST /api/paypal-webhook
// Configure this URL in PayPal and set PAYPAL_WEBHOOK_ID for signature verification.
import { paidEntitlementPatch, revokePaymentPatch, savedVerifiedPayment } from '../../src/lib/entitlement.js'
import { subscriptionPlan } from '../../src/lib/subscriptionPlans.js'
// Activating a subscription only starts its free trial. Payment is granted
// exclusively by a signed, completed $50 PayPal sale event.
const PAID_EVENTS = new Set(['PAYMENT.SALE.COMPLETED'])
const ACTIVATION_EVENTS = new Set(['BILLING.SUBSCRIPTION.ACTIVATED'])
const REVOCATION_EVENTS = new Set(['PAYMENT.SALE.REVERSED', 'PAYMENT.SALE.REFUNDED'])
const STOP_EVENTS = new Set([
  'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
  'BILLING.SUBSCRIPTION.SUSPENDED',
  'BILLING.SUBSCRIPTION.CANCELLED',
  'BILLING.SUBSCRIPTION.EXPIRED',
])

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  })

export const onRequestOptions = () => new Response('', {
  headers: {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, paypal-auth-algo, paypal-cert-url, paypal-transmission-id, paypal-transmission-sig, paypal-transmission-time',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  },
})

async function token(base, id, secret) {
  const r = await fetch(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(`${id}:${secret}`), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  })
  return r.json()
}

async function verifyWebhook({ base, accessToken, request, event, webhookId }) {
  const body = {
    auth_algo: request.headers.get('paypal-auth-algo'),
    cert_url: request.headers.get('paypal-cert-url'),
    transmission_id: request.headers.get('paypal-transmission-id'),
    transmission_sig: request.headers.get('paypal-transmission-sig'),
    transmission_time: request.headers.get('paypal-transmission-time'),
    webhook_id: webhookId,
    webhook_event: event,
  }
  const r = await fetch(`${base}/v1/notifications/verify-webhook-signature`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  return data.verification_status === 'SUCCESS'
}

function subscriptionIdFrom(event) {
  const r = event.resource || {}
  return r.billing_agreement_id || r.subscription_id || (String(r.id || '').startsWith('I-') ? r.id : '') || ''
}

function verifiedPaymentFrom(event, plan) {
  const r = event.resource || {}
  const amount = Number(r.amount?.total ?? r.amount?.value ?? r.transaction_info?.transaction_amount?.value)
  const currency = String(r.amount?.currency || r.amount?.currency_code || r.transaction_info?.transaction_amount?.currency_code || '').toUpperCase()
  const state = String(r.state || r.status || 'COMPLETED').toUpperCase()
  if (state !== 'COMPLETED' || !Number.isFinite(amount) || amount !== plan?.price || currency !== 'USD') return null
  return { amount, currency, planId: plan.id, id: r.id || null, time: r.create_time || event.create_time || null, source: 'verified_webhook' }
}

function originalSaleId(event) {
  const resource = event.resource || {}
  if (event.event_type === 'PAYMENT.SALE.REVERSED') return resource.sale_id || resource.id || null
  const saleLink = (resource.links || []).find((link) => link.rel === 'sale')?.href
  return resource.sale_id || (saleLink ? saleLink.split('/').pop() : null)
    || (event.resource_type === 'sale' ? resource.id : null)
}

async function originalSale(base, accessToken, saleId) {
  const r = await fetch(`${base}/v1/payments/sale/${encodeURIComponent(saleId)}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  })
  if (!r.ok) throw new Error('original_sale_lookup_failed')
  return r.json()
}

async function findClinicByPayment(supaUrl, headers, saleId) {
  if (!saleId) return null
  const url = new URL(`${supaUrl}/rest/v1/clinics`)
  url.searchParams.set('select', 'id,data')
  url.searchParams.set('data->>subscriptionVerifiedPaymentId', `eq.${saleId}`)
  const r = await fetch(url, { headers })
  if (!r.ok) throw new Error('payment_clinic_lookup_failed')
  const rows = await r.json()
  return Array.isArray(rows) ? rows[0] || null : null
}

async function findClinicBySubscription(supaUrl, headers, subscriptionId) {
  const url = new URL(`${supaUrl}/rest/v1/clinics`)
  url.searchParams.set('select', 'id,data')
  url.searchParams.set('data->>paypalSubscriptionId', `eq.${subscriptionId}`)
  const r = await fetch(url, { headers })
  const rows = await r.json()
  return Array.isArray(rows) && rows[0] ? rows[0] : null
}

async function findTrialBySubscription(supaUrl, headers, subscriptionId) {
  const url = new URL(`${supaUrl}/rest/v1/subscription_trials`)
  url.searchParams.set('select', 'paypal_subscription_id')
  url.searchParams.set('paypal_subscription_id', `eq.${subscriptionId}`)
  const r = await fetch(url, { headers })
  if (!r.ok) throw new Error(await r.text())
  const rows = await r.json().catch(() => [])
  return Array.isArray(rows) && rows[0] ? rows[0] : null
}

async function paypalSubscription(base, accessToken, subscriptionId) {
  const r = await fetch(`${base}/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  })
  if (!r.ok) throw new Error(await r.text())
  return r.json()
}

// An old PayPal approval link may outlive the browser visit. Even when the
// customer closes the tab before returning, a signed activation must retire
// that stale trial. Never infer a replacement from a missing row alone.
async function supersededTrial(supaUrl, headers, base, accessToken, sub, subscriptionId) {
  const [clinic, tier, mode, , rootId] = String(sub.custom_id || '').split('--')
  if (sub.id !== subscriptionId || !clinic || mode !== 'trial' || !subscriptionPlan(tier)
      || sub.status !== 'ACTIVE' || sub.billing_info?.last_payment) return false
  const url = new URL(`${supaUrl}/rest/v1/subscription_trials`)
  url.searchParams.set('select', 'paypal_subscription_id')
  url.searchParams.set('clinic_id', `eq.${clinic}`)
  const response = await fetch(url, { headers })
  if (!response.ok) throw new Error('trial_lookup_failed')
  const rows = await response.json()
  const currentId = rows.length === 1 && rows[0].paypal_subscription_id
  if (!currentId || currentId === subscriptionId) return false
  const current = await paypalSubscription(base, accessToken, currentId)
  const [owner, nextTier, nextMode, , currentRoot] = String(current.custom_id || '').split('--')
  return current.id === currentId && owner === clinic && Boolean(subscriptionPlan(nextTier))
    && nextMode === 'trial' && currentRoot === (rootId || subscriptionId)
}

async function cancelTrialReservation(supaUrl, headers, subscriptionId) {
  const url = new URL(`${supaUrl}/rest/v1/subscription_trials`)
  url.searchParams.set('paypal_subscription_id', `eq.${subscriptionId}`)
  const r = await fetch(url, {
    method: 'PATCH',
    headers: { ...headers, Prefer: 'return=minimal' },
    body: JSON.stringify({ status: 'cancelled', updated_at: new Date().toISOString() }),
  })
  if (!r.ok) throw new Error(await r.text())
}

async function updateClinic(supaUrl, headers, clinic, patch) {
  await saveSubscription(supaUrl, headers, clinic.id, clinic.data, { ...clinic.data, ...patch })
}

export const onRequestPost = async ({ request, env }) => {
  const id = env.PAYPAL_CLIENT_ID, secret = env.PAYPAL_SECRET, webhookId = env.PAYPAL_WEBHOOK_ID
  const supaUrl = env.SUPABASE_URL, serviceKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!id || !secret || !webhookId) return json({ ok: false, error: 'paypal_webhook_not_configured' }, 503)
  if (!supaUrl || !serviceKey) return json({ ok: false, error: 'supabase_not_configured' }, 503)

  let event
  try { event = JSON.parse(await request.text()) } catch { return json({ ok: false, error: 'bad_json' }, 400) }

  try {
    const base = (env.PAYPAL_BASE || 'https://api-m.paypal.com').replace(/\/$/, '')
    const tok = await token(base, id, secret)
    if (!tok.access_token) return json({ ok: false, error: 'auth_failed' }, 400)
    const verified = await verifyWebhook({ base, accessToken: tok.access_token, request, event, webhookId })
    if (!verified) return json({ ok: false, error: 'bad_signature' }, 401)

    const eventType = event.event_type
    if (!PAID_EVENTS.has(eventType) && !STOP_EVENTS.has(eventType) && !ACTIVATION_EVENTS.has(eventType) && !REVOCATION_EVENTS.has(eventType)) return json({ ok: true, ignored: eventType })

    let subscriptionId = subscriptionIdFrom(event)
    if (!subscriptionId && !REVOCATION_EVENTS.has(eventType)) return json({ ok: true, ignored: 'no_subscription_id' })

    const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' }
    // Bind the trial to PayPal as soon as it becomes active. This catches a
    // second app account even if the customer closes the browser before the
    // return URL calls paypal-capture.
    if (ACTIVATION_EVENTS.has(eventType)) {
      const trial = await findTrialBySubscription(supaUrl, headers, subscriptionId)
      const subscription = await paypalSubscription(base, tok.access_token, subscriptionId)
      if (!trial) {
        if (!await supersededTrial(supaUrl, headers, base, tok.access_token, subscription, subscriptionId))
          return json({ ok: true, ignored: 'trial_not_found', subscriptionId })
        await cancelSubscription(base, tok.access_token, subscriptionId, 'Replaced trial checkout')
        return json({ ok: true, cancelledSupersededTrial: true, subscriptionId })
      }
      const claimed = await claimPaypalIdentity(supaUrl, headers, subscriptionId, subscription)
      if (claimed === null) {
        await cancelSubscription(base, tok.access_token, subscriptionId, 'Replaced trial checkout')
        return json({ ok: true, cancelledSupersededTrial: true, subscriptionId })
      }
      if (!claimed) {
        await cancelSubscription(base, tok.access_token, subscriptionId)
        await cancelTrialReservation(supaUrl, headers, subscriptionId)
        return json({ ok: true, cancelledDuplicateTrial: true, subscriptionId })
      }
      return json({ ok: true, trialIdentityClaimed: true, subscriptionId })
    }

    const saleId = REVOCATION_EVENTS.has(eventType) ? originalSaleId(event) : null
    let sale = event.event_type === 'PAYMENT.SALE.REVERSED' ? event.resource : null
    if (REVOCATION_EVENTS.has(eventType) && saleId && (!subscriptionId || !sale?.create_time)) {
      sale = await originalSale(base, tok.access_token, saleId)
      subscriptionId = subscriptionId || sale.billing_agreement_id || ''
    }
    const clinic = (subscriptionId ? await findClinicBySubscription(supaUrl, headers, subscriptionId) : null)
      || (REVOCATION_EVENTS.has(eventType) ? await findClinicByPayment(supaUrl, headers, saleId) : null)
    if (!clinic) return json({ ok: true, ignored: 'clinic_not_found_for_subscription' })

    const now = new Date().toISOString()
    if (REVOCATION_EVENTS.has(eventType)) {
      if (!saleId) return json({ ok: true, ignored: 'no_original_sale_id' })
      const payment = savedVerifiedPayment(clinic.data)
      const resource = event.resource || {}
      const refundAmount = Number(resource.amount?.total ?? resource.amount?.value)
      const fullRefund = eventType === 'PAYMENT.SALE.REVERSED'
        || (String(sale?.state || '').toUpperCase() === 'REFUNDED')
        || (Number.isFinite(refundAmount) && refundAmount >= Number(sale?.amount?.total ?? sale?.amount?.value ?? payment?.amount) - 0.01
          && String(resource.amount?.currency || resource.amount?.currency_code || '').toUpperCase() === 'USD')
      // A partial refund is a business decision: flag it for review instead of
      // silently taking away the entire purchased year.
      if (!fullRefund) {
        await updateClinic(supaUrl, headers, clinic, { subscriptionRefundReview: { saleId, eventId: event.id, receivedAt: now, amount: refundAmount || null } })
        return json({ ok: true, refundReviewRequired: true })
      }
      const revoked = revokePaymentPatch(clinic.data, {
        id: saleId,
        time: payment?.id === saleId ? payment.time : sale?.create_time || null,
        eventId: event.id,
        revokedAt: event.create_time || now,
      })
      await updateClinic(supaUrl, headers, clinic, { ...revoked, subscriptionLastEvent: eventType })
      return json({ ok: true, paid: revoked.paid, paymentRevoked: true })
    }
    if (STOP_EVENTS.has(eventType)) {
      const eventTime = Date.parse(event.create_time || '')
      const previousTime = Date.parse(clinic.data.subscriptionStatusUpdatedAt || '')
      if (Number.isFinite(previousTime) && (!Number.isFinite(eventTime) || eventTime < previousTime))
        return json({ ok: true, ignored: 'stale_subscription_event' })
      await updateClinic(supaUrl, headers, clinic, {
        ...paidEntitlementPatch(clinic.data),
        subscriptionStatus: eventType.replace('BILLING.SUBSCRIPTION.', '').replace('PAYMENT.SALE.', ''),
        subscriptionStatusUpdatedAt: event.create_time || now,
        subscriptionStoppedAt: now,
        subscriptionLastEvent: eventType,
      })
      return json({ ok: true, paid: paidEntitlementPatch(clinic.data).paid, subscriptionId })
    }

    const payment = verifiedPaymentFrom(event, subscriptionPlan(clinic.data.subscriptionPlan || 'pro'))
    if (!payment) {
      return json({ ok: true, ignored: 'payment_amount_or_currency_mismatch', subscriptionId })
    }

    const entitlement = paidEntitlementPatch(clinic.data, payment)
    await updateClinic(supaUrl, headers, clinic, {
      ...entitlement,
      subscriptionLastEvent: eventType,
    })
    return json({ ok: true, paid: entitlement.paid, paidThrough: entitlement.paidThrough, subscriptionId })
  } catch (e) {
    return json({ ok: false, error: 'server_error', message: String(e.message || e) }, 500)
  }
}
