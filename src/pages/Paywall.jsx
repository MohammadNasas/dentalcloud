import { preferredPlan } from '../lib/subscriptionPlans.js'
import { isStudentEmail } from '../lib/studentEmail.js'
import { manualTrialNeedsPayment } from '../lib/entitlement.js'
import { useState } from 'react'
import { Check, ArrowRight, LogOut, GraduationCap, Crown } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import { useStore } from '../context/StoreContext'
import { BILLING_PLANS as TIERS, tierPeriodLabel } from '../lib/db'
import { PACKAGE_FEATURES, fullFeatures } from '../lib/packages'
import { startPaypalCheckout } from '../lib/payments'
import { paymentErrorMessage } from '../lib/paymentErrors.js'
import { isInAppBrowser, openInBrowserNotice } from '../lib/inAppBrowser'
import { Spinner } from '../components/ui'
import { cx } from '../lib/utils'
import SubscriptionCheckout from '../components/SubscriptionCheckout'
import PaymentHelp from '../components/PaymentHelp'
import logo from '../lib/logo'
import { useSaveAction } from '../lib/useSaveAction'
import { useCheckoutPending } from '../lib/useCheckoutPending'

const ICONS = { student: GraduationCap, pro: Crown, pro_monthly: Crown }

// Shown to a cloud account that hasn't paid yet — they must pay to enter the app.
export default function Paywall() {
  const { t, lang, L, isRTL, toggleLang } = useI18n()
  const { clinic, currentUser, logout, setTier } = useStore()
  const trialExpired = manualTrialNeedsPayment(clinic)
  const plans = Object.values(TIERS).filter(plan => plan.price > 0 || (!trialExpired && isStudentEmail(currentUser?.email)))
  const usedTrial = Boolean(trialExpired || clinic?.trialUsedAt || clinic?.trialStartedAt || clinic?.paypalSubscriptionId)
  const [selected, setSelected] = useState(preferredPlan(clinic, currentUser))
  const [pending, setPending] = useCheckoutPending()
  const [error, setError] = useState('')
  const [paidOnly, setPaidOnly] = useState(usedTrial)
  const { saving, runSave } = useSaveAction()
  function pay(checkoutMode) { return runSave(async () => {
    setError('')
    // PayPal won't open inside Instagram/Facebook in-app browsers — guide the
    // user to a real browser instead of redirecting into a dead end.
    if (isInAppBrowser()) { openInBrowserNotice(true); return }
    setPending(checkoutMode)
    const res = await startPaypalCheckout({ tier: selected, clinicId: clinic.id, customerName: clinic.name, email: currentUser?.email, checkoutMode })
    if (res.ok && res.url) { window.location.href = res.url; return }
    setPending(null)
    if (res.error === 'trial_already_used' || res.requiresPaidCheckout) {
      setPaidOnly(true)
      setError(t('packages.trialAlreadyUsed'))
    } else {
      setError(paymentErrorMessage(res, lang))
    }
  }) }

  function activateFreePlan() { return runSave(async () => {
    setError('')
    await setTier('student')
  }) }

  const tier = TIERS[selected]
  const feats = fullFeatures(selected)

  return (
    <div className="min-h-screen bg-gradient-to-br from-brand-700 via-brand-600 to-teal-800 px-3 py-3 sm:px-6 sm:py-5">
      <div className="mx-auto max-w-4xl">
        <div className="mb-3 flex items-center justify-between text-white">
          <div className="flex items-center gap-1.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl overflow-hidden bg-white/15 backdrop-blur"><img src={logo} alt="logo" className="h-full w-full object-cover" /></div>
            <span className="text-base font-extrabold sm:text-xl">{t('app.name')}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button onClick={toggleLang} className="rounded-xl bg-white/15 px-3 py-2 text-sm font-bold backdrop-blur">{lang === 'ar' ? 'EN' : 'ع'}</button>
            <button onClick={logout} className="flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-sm font-bold backdrop-blur"><LogOut size={15} /> {t('nav.logout')}</button>
          </div>
        </div>

        <div className="text-center text-white">
          <h1 className="text-xl font-extrabold sm:text-2xl">{t(trialExpired ? 'packages.trialEndedTitle' : 'packages.activateTitle')}</h1>
          {trialExpired && <p className="mt-1 text-sm text-white/90">{t('packages.trialEndedSub')}</p>}
        </div>

        <div className={cx('mx-auto mt-3 grid max-w-md gap-2 md:mt-5 md:gap-3', plans.length === 2 ? 'md:max-w-2xl md:grid-cols-2' : 'md:max-w-4xl md:grid-cols-3')}>
          {plans.map(ti => {
            const Icon = ICONS[ti.id]
            const active = selected === ti.id
            return (
              <button key={ti.id} type="button" aria-pressed={active} disabled={Boolean(pending) || saving}
                onClick={() => { setSelected(ti.id); setError('') }}
                className={cx('flex min-h-[60px] items-center gap-2 rounded-2xl border-2 px-3 py-2 text-start transition md:flex-wrap md:px-4 md:py-3',
                  active ? 'border-white bg-white text-ink-800 shadow-lg' : 'border-white/30 bg-white/10 text-white hover:bg-white/20')}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-white" style={{ background: PACKAGE_FEATURES[ti.id].accent }}><Icon size={17} /></span>
                <span className="flex-1">
                  <span className="block text-sm font-extrabold">{L(ti)}</span>
                  {ti.price > 0 && paidOnly && <span className={cx('block text-xs font-semibold', active && 'text-amber-800')}>{t('packages.noTrialBadge')}</span>}
                </span>
                <span className="text-base font-extrabold md:order-last md:w-full md:text-xl">
                  {ti.price === 0 ? t('packages.free') : <><bdi dir="ltr">${ti.price}</bdi> <span className="text-xs font-medium">{tierPeriodLabel(ti, t)}</span></>}
                </span>
                <span className={cx('flex h-5 w-5 shrink-0 items-center justify-center rounded-full', active ? 'bg-brand-600 text-white' : 'border border-white/60')}>
                  {active && <Check size={13} />}
                </span>
              </button>
            )
          })}
        </div>

        <div className={cx('mx-auto mt-4 max-w-md', tier.price > 0 && 'md:max-w-2xl')}>
          {tier.price === 0 ? (
            <button onClick={activateFreePlan} disabled={saving || Boolean(pending)} className="btn w-full bg-white !py-3.5 text-base font-extrabold text-brand-700 hover:bg-white/90">
              {t('packages.buyNow')} <ArrowRight size={18} className={isRTL ? 'rotate-180' : ''} />
            </button>
          ) : (
            <>
              <div className="rounded-2xl bg-white p-3 shadow-lg sm:p-5">
                <SubscriptionCheckout tier={tier} paidOnly={paidOnly} pending={pending} onCheckout={pay} error={error} />
              </div>
              <PaymentHelp />
            </>
          )}
        </div>
        {/* Selected plan features */}
        <div className="mt-5 rounded-2xl bg-white/10 p-5 backdrop-blur">
          <div className="grid gap-2 sm:grid-cols-2">
            {feats.slice(0, 8).map((f, i) => (
              <div key={i} className="flex items-start gap-2 text-sm text-white/90"><Check size={15} className="mt-0.5 shrink-0 text-white" />{L(f)}</div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
