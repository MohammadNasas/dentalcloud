import { useId, useState } from 'react'
import { Check, CreditCard, Gift, Landmark, Lock, Wallet } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import { tierPeriodLabel } from '../lib/db'
import { cx } from '../lib/utils'
import BankTransferPanel from './BankTransferPanel'
import { Spinner } from './ui'

function PaymentMethod({ active, onClick, icon: Icon, children }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className={cx('flex min-h-[46px] min-w-0 items-center justify-center gap-1.5 rounded-xl border px-1.5 py-2 text-xs font-bold transition focus-visible:outline-brand-700 sm:text-sm',
        active ? 'border-brand-600 bg-brand-50 text-brand-800 ring-1 ring-brand-600' : 'border-ink-200 bg-white text-ink-600 hover:border-brand-400')}>
      <Icon size={17} className="shrink-0" aria-hidden />
      <span>{children}</span>
      {active && <Check size={15} strokeWidth={3} className="shrink-0" aria-hidden />}
    </button>
  )
}

function StartOption({ mode, tier, pending, onCheckout }) {
  const { t } = useI18n()
  const paid = mode === 'paid'
  const Icon = paid ? CreditCard : Gift
  const monthly = tier.period === 'month'
  const descriptionId = useId()
  const label = paid ? t('packages.noTrial') : t(monthly ? 'packages.freeDays' : 'packages.freeMonth')
  const [prefix, suffix] = t(monthly ? 'packages.afterMonthTrial' : 'packages.afterYearTrial').split('{price}')
  return (
    <div className={cx('flex min-w-0 flex-col items-center rounded-2xl border px-2 py-3 text-center sm:p-4',
      paid ? 'border-brand-200 bg-brand-50/60' : 'border-ink-200 bg-white')}>
      <div id={descriptionId} className="mb-3">
        <p className="flex items-center justify-center gap-1.5 text-xs font-bold text-brand-800 sm:text-sm">
          <Icon size={16} aria-hidden /> {label}
        </p>
        <p className="mb-1 mt-2 flex items-baseline justify-center gap-1.5 text-xs font-semibold text-ink-600 sm:text-sm">
          <bdi dir="ltr" className="text-2xl font-extrabold tracking-tight text-ink-900 sm:text-3xl">${paid ? tier.price : 0}</bdi>
          {t('packages.dueToday')}
        </p>
        <p className="text-xs font-semibold text-ink-600 sm:text-sm">
          {paid ? t(monthly ? 'packages.fullMonth' : 'packages.fullYear') : <>{prefix}<bdi dir="ltr">${tier.price}</bdi>{suffix}</>}
        </p>
      </div>
      <button type="button" onClick={() => onCheckout(mode)} disabled={Boolean(pending)}
        aria-busy={pending === mode} aria-describedby={descriptionId}
        className={cx('btn mt-auto min-h-[46px] w-full border !px-1 !font-extrabold focus-visible:!ring-brand-400',
          paid ? 'border-brand-700 bg-brand-700 text-white hover:bg-brand-800' : 'border-brand-600 bg-white text-brand-800 hover:bg-brand-50')}>
        {pending === mode ? <Spinner /> : t(paid ? 'packages.subscribeNow' : 'packages.tryFree')}
      </button>
    </div>
  )
}

// Only a deliberate click chooses a PayPal billing schedule. A rejected trial
// can hide the trial option, but it must never submit a paid request.
export default function SubscriptionCheckout({ tier, paidOnly, pending, onCheckout, error }) {
  const { t, L } = useI18n()
  const [method, setMethod] = useState('paypal')
  return (
    <div>
      <fieldset disabled={Boolean(pending)}>
        <legend className="mb-2 text-sm font-bold text-ink-700">{t('packages.paymentMethod')}</legend>
        <div className="grid grid-cols-2 gap-2">
          <PaymentMethod active={method === 'paypal'} onClick={() => setMethod('paypal')} icon={Wallet}>PayPal</PaymentMethod>
          <PaymentMethod active={method === 'bank'} onClick={() => setMethod('bank')} icon={Landmark}>{t('packages.payBank')}</PaymentMethod>
        </div>
      </fieldset>
      {method === 'bank' ? (
        <BankTransferPanel amount={tier.price} planLabel={`${L(tier)} · ${tierPeriodLabel(tier, t)}`} />
      ) : (
        <div className="mt-4 border-t border-ink-100 pt-3 text-center">
          {error && <p role="alert" className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">{error}</p>}
          {paidOnly ? (
            <p className="mb-3 text-sm font-semibold text-ink-600">{t('packages.paidWithoutTrialNotice')}</p>
          ) : (
            <h2 className="mb-3 text-lg font-extrabold text-ink-900">{t('packages.startOptions')}</h2>
          )}
          <div className={cx('grid gap-2 sm:gap-3', !paidOnly && 'grid-cols-2')} aria-live="polite">
            <StartOption mode="paid" tier={tier} pending={pending} onCheckout={onCheckout} />
            {!paidOnly && <StartOption mode="trial" tier={tier} pending={pending} onCheckout={onCheckout} />}
          </div>
          {!paidOnly && <p className="mt-3 text-xs font-semibold leading-relaxed text-ink-600 sm:text-sm">
            {t('packages.automaticRenewal')}
          </p>}
          <p className="mt-2 flex items-center justify-center gap-1 text-xs text-ink-500">
            <Lock size={12} className="shrink-0" aria-hidden /> {t('packages.confirmPaypal')}
          </p>
        </div>
      )}
    </div>
  )
}
