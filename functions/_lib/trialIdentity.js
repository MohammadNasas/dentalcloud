// An activation and a plan switch contend on the same row. A successful
// HTTP status with zero updated rows means that the old link lost the race.
// Only a unique index conflict (or absent identity) means a duplicate trial.
export async function claimPaypalIdentity(supaUrl, headers, subscriptionId, subscription) {
  const payerId = String(subscription?.subscriber?.payer_id || '').trim()
  const email = String(subscription?.subscriber?.email_address || '').trim().toLowerCase()
  const paymentTokenId = String(
    subscription?.subscriber?.payment_source?.card?.attributes?.vault?.id
    || subscription?.subscriber?.payment_source?.paypal?.attributes?.vault?.id
    || subscription?.payment_source?.card?.attributes?.vault?.id
    || subscription?.payment_source?.paypal?.attributes?.vault?.id
    || ''
  ).trim()
  if (!payerId && !email && !paymentTokenId) return false
  const url = new URL(`${supaUrl}/rest/v1/subscription_trials`)
  url.searchParams.set('paypal_subscription_id', `eq.${subscriptionId}`)
  const r = await fetch(url, {
    method: 'PATCH',
    headers: { ...headers, Prefer: 'return=representation' },
    body: JSON.stringify({
      ...(payerId ? { paypal_payer_id: payerId } : {}),
      ...(email ? { paypal_email: email } : {}),
      ...(paymentTokenId ? { paypal_payment_token_id: paymentTokenId } : {}),
      updated_at: new Date().toISOString(),
    }),
  })
  if (r.status === 409) return false
  if (!r.ok) throw new Error(`paypal_identity_claim_failed: ${await r.text()}`)
  const rows = await r.json()
  if (!Array.isArray(rows) || rows.length > 1) throw new Error('invalid_identity_claim_response')
  return rows.length === 1 ? true : null
}

export async function cancelSubscription(base, accessToken, subscriptionId, reason = 'Free trial already used by this PayPal account') {
  const response = await fetch(`${base}/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  })
  // A failed cancellation must not acknowledge an activation webhook.
  if (!response.ok) throw new Error('trial_cancellation_failed')
}
