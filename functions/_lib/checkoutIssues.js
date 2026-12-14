import { database, uuid } from './loyaltyAccess.js'

const known = new Set([
  'request_failed','server_error','subscription_failed','checkout_resume_failed','checkout_resume_unavailable',
  'auth_failed','subscription_not_active','subscription_lookup_failed','trial_already_used','pending_other_plan',
  'subscription_clinic_mismatch','bad_subscription_reference','trial_not_reserved','amount_mismatch',
])
// Run off the checkout's critical path. Keep only known categories. The RPC
// checks ownership independently and coalesces rapid repeats for one minute.
export function trackCheckout(stage, handler) {
  return async context => {
    const actor = {}
    const result = await handler(context,actor)
    if (!result.ok && context.waitUntil && uuid(actor.user) && uuid(actor.clinic)) {
      context.waitUntil((async () => {
        try {
          const {error} = await result.clone().json()
          if (!known.has(error)) return
          await database(context.env)('rpc/record_checkout_issue','POST',{
            p_user:actor.user,p_clinic:actor.clinic,p_stage:stage,p_code:error,
          })
        } catch { /* Monitoring must never change the checkout response. */ }
      })())
    }
    return result
  }
}
