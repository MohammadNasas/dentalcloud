import { useState } from 'react'
import { Percent, Pencil, Check } from 'lucide-react'
import { useStore } from '../../context/StoreContext'
import { useI18n } from '../../i18n/I18nContext'
import { useSaveAction } from '../../lib/useSaveAction'
import { approveDiscount, treatmentTotals } from '../../lib/treatmentBilling'
import { money } from '../../lib/utils'
import { Field, Modal } from '../ui'

export default function AdministrationDiscount({ patient }) {
  const { lang } = useI18n()
  const ar = lang === 'ar'
  const { clinic, recordsForPatient, updatePatient, currentUser, patientReadOnly, readOnly, demoMode, allowed } = useStore()
  const currency = clinic?.settings?.currency || 'JOD'
  const records = recordsForPatient(patient.id)
  const totals = treatmentTotals(patient, records, currency)
  const [editing, setEditing] = useState(false)
  const saved = patient.administrationDiscount
  if (patientReadOnly || !allowed('payments.view')) return null
  return <section className="card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2 font-bold text-ink-700"><Percent size={17} className="text-brand-600" />{ar ? 'خصم الطبيب' : 'Doctor discount'}</div>
      <button className="btn-ghost !py-1.5 text-xs" disabled={readOnly || demoMode || !allowed('discounts.manage')} onClick={() => setEditing(true)}><Pencil size={14} />{saved ? (ar ? 'تعديل الخصم' : 'Edit discount') : (ar ? 'إضافة خصم' : 'Add discount')}</button>
    </div>
    <div className="mt-3 grid grid-cols-3 gap-2 text-center">
      {[
        [ar ? 'قبل الخصم' : 'Before discount', totals.grossFees],
        [ar ? 'خصم الطبيب' : 'Discount', totals.discount],
        [ar ? 'الصافي المطلوب' : 'Net fees', totals.fees],
      ].map(([label, amount], i) => <div key={label} className={i === 2 ? 'rounded-xl bg-brand-50 p-2 text-brand-800' : 'p-2 text-ink-600'}><p className="text-[11px]">{label}</p><p className="mt-1 font-bold">{money(amount, currency)}</p></div>)}
    </div>
    {saved?.currency && saved.currency !== currency && <p className="mt-2 text-xs text-amber-700">{ar ? 'الخصم محفوظ بعملة سابقة؛ راجعه قبل اعتماده بالعملة الحالية.' : 'The saved discount uses a previous currency. Review it before approving in the current currency.'}</p>}
    {saved?.reason && <p className="mt-2 text-xs text-ink-400">{saved.reason}</p>}
    {editing && <DiscountEditor key={patient.id} {...{ patient, records, currency, updatePatient, currentUser }} onClose={() => setEditing(false)} />}
  </section>
}

function DiscountEditor({ patient, records, currency, updatePatient, currentUser, onClose }) {
  const { lang } = useI18n()
  const ar = lang === 'ar'
  const previous = patient.administrationDiscount
  const [mode, setMode] = useState(previous?.mode || 'amount')
  const [value, setValue] = useState(String(previous?.value || ''))
  const [reason, setReason] = useState(previous?.reason || '')
  const [error, setError] = useState('')
  const { saving, runSave } = useSaveAction()
  let candidate, invalid = false
  try { candidate = approveDiscount(records, { mode, value, currency, reason, doctorId: currentUser?.id }) } catch { invalid = true }
  const totals = treatmentTotals({ administrationDiscount: candidate }, records, currency)
  async function save() {
    return runSave(async () => {
      if (invalid) return
      setError('')
      try {
        const result = await updatePatient(patient.id, { administrationDiscount: candidate })
        if (!result || (candidate ? result.administrationDiscount?.approvedAt !== candidate.approvedAt || result.administrationDiscount?.amount !== candidate.amount : result.administrationDiscount != null)) {
          setError(ar ? 'لم يُؤكَّد حفظ الخصم. تحقق من الاتصال وتحديث قاعدة البيانات ثم حاول مجددًا.' : 'The discount was not confirmed. Check the connection and database update, then retry.')
          return
        }
        onClose()
      } catch { setError(ar ? 'تعذر حفظ الخصم. حاول مجددًا.' : 'Could not save the discount. Please retry.') }
    })
  }
  return <Modal open size="md" title={ar ? 'اعتماد خصم الطبيب' : 'Approve doctor discount'} onClose={() => { if (!saving) onClose() }}
    footer={<><button className="btn-ghost" disabled={saving} onClick={onClose}>{ar ? 'إلغاء' : 'Cancel'}</button><button className="btn-primary" disabled={saving || invalid || value === ''} onClick={save}><Check size={16} />{saving ? (ar ? 'جارٍ الحفظ…' : 'Saving…') : (ar ? 'اعتماد الخصم' : 'Approve discount')}</button></>}>
    <fieldset disabled={saving} className="space-y-4">
      <p className="text-sm leading-6 text-ink-500">{ar ? 'يُطبّق على العلاجات الحالية فقط، ولا يشمل الرصيد السابق أو العلاجات التي تضيفها لاحقًا. أدخل صفرًا لإلغاء الخصم.' : 'Applies only to current treatments, excluding opening balances and future treatments. Enter zero to remove the discount.'}</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label={ar ? 'نوع الخصم' : 'Discount type'}><select aria-label={ar ? 'نوع الخصم' : 'Discount type'} className="input" value={mode} onChange={e => setMode(e.target.value)}><option value="amount">{ar ? 'مبلغ ثابت' : 'Fixed amount'} ({currency})</option><option value="percent">{ar ? 'نسبة مئوية' : 'Percentage'} (%)</option></select></Field>
        <Field label={ar ? 'قيمة الخصم' : 'Discount value'}><input aria-label={ar ? 'قيمة الخصم' : 'Discount value'} className="input" type="number" min="0" max={mode === 'percent' ? 100 : undefined} step="0.001" value={value} onChange={e => setValue(e.target.value)} /></Field>
      </div>
      <Field label={ar ? 'سبب الخصم (اختياري)' : 'Reason (optional)'}><input aria-label={ar ? 'سبب الخصم (اختياري)' : 'Reason (optional)'} className="input" maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></Field>
      {invalid ? <p role="alert" className="text-sm text-rose-600">{ar ? 'أدخل خصمًا صالحًا لا يتجاوز تكلفة العلاجات أو 100%.' : 'Enter a valid discount within treatment fees or 100%.'}</p> :
        <div className="rounded-xl bg-brand-50 p-4 text-sm text-brand-900"><div className="flex justify-between"><span>{ar ? 'قيمة الخصم' : 'Discount'}</span><b>{money(totals.discount, currency)}</b></div><div className="mt-2 flex justify-between"><span>{ar ? 'الصافي بعد الخصم' : 'Net fees after discount'}</span><b>{money(totals.fees, currency)}</b></div></div>}
      {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
    </fieldset>
  </Modal>
}
