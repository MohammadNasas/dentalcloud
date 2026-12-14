import { useFormDraft } from '../lib/useFormDraft'
import DraftNotice from './DraftNotice'
import { fileNumberKey } from '../lib/patientNumbers'
import { useLayoutEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { UserPlus, Save } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import { useStore } from '../context/StoreContext'
import { Modal, Field, Segmented } from './ui'
import { toast } from './anim'
import { calcAge } from '../lib/utils'
import { backend } from '../lib/backend'
import { useSaveAction } from '../lib/useSaveAction'
import BirthDatePicker from './BirthDatePicker'

const empty = {
  name: '', fileNo: '', phone: '', gender: '', dob: '',
  occupation: '', address: '', complaint: '',
}

export default function PatientFormModal({ open, onClose, patient, onSaved }) {
  const { t, lang } = useI18n()
  const { addPatient, updatePatient, patients, doctors, currentUser, can, allowed, readOnly } = useStore()
  const navigate = useNavigate()
  const draft = useFormDraft('patient:' + (patient?.id || 'new'), () => ({
    ...empty,
    ...Object.fromEntries(Object.keys(empty).map((key) => [key, patient?.[key] ?? empty[key]])),
    id: patient?.id || backend.genId('patient'),
    assignedDoctorId: patient?.assignedDoctorId || patient?.createdBy || currentUser?.id,
    name: patient ? (lang === 'ar' ? patient.nameAr || patient.name : patient.name || patient.nameAr) : '',
  }), open)
  const form = draft.value
  const setForm = draft.set
  const { saving, runSave } = useSaveAction()

  const currentForm = useRef(null)
  useLayoutEffect(() => {
    currentForm.current = open ? form : null
    return () => { currentForm.current = null }
  }, [open, form])
  const key = fileNumberKey(form.fileNo)
  const duplicate = key && patients.some(p => p.id !== form.id && fileNumberKey(p.fileNo) === key)
  const conflict = duplicate && key !== fileNumberKey(patient?.fileNo)
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))
  const age = form.dob ? calcAge(form.dob) : form.age || ''

  function submit() { return runSave(async () => {
    // One name, mirrored to nameAr, so the edited name shows in every language.
    const data = { ...form, id: form.id, nameAr: form.name, age,
      fileNo: String(form.fileNo ?? '').trim() || patient?.fileNo || '' }
    if (!allowed('clinical.edit')) delete data.complaint
    // Global retry uses the same confirmation. Never clear a newer edit or a reopened form.
    async function confirmed(saved) {
      if (currentForm.current !== form) return
      await draft.clear()
      if (currentForm.current !== form) return
      toast(t('common.saved'))
      onClose()
      if (onSaved) onSaved(saved.id)
      else if (!patient) navigate(`/patients/${saved.id}`)
    }
    if (patient) await updatePatient(patient.id, data, confirmed)
    else await addPatient(data, confirmed)
  }) }

  return (
    <Modal helpId={patient ? "03-edit-patient" : "01-add-patient"}
      open={open}
      onClose={() => { if (!saving) onClose() }}
      size="lg"
      title={patient ? t('patient.editPatient') : t('patient.newPatient')}
      icon={<UserPlus size={18} className="text-brand-500" />}
      footer={
        <>
          <button onClick={onClose} disabled={saving} className="btn-ghost">{t('common.cancel')}</button>
          <button onClick={submit} className="btn-primary" disabled={readOnly || !allowed(patient ? 'patients.edit' : 'patients.create') || saving || draft.blocked || conflict || !form.name}><Save size={16} /> {saving ? (lang === 'ar' ? 'جارٍ الحفظ…' : 'Saving…') : t('common.save')}</button>
        </>
      }
    >
      <DraftNotice draft={draft} />
      <fieldset disabled={readOnly || !allowed(patient ? 'patients.edit' : 'patients.create') || saving || draft.blocked} className="grid gap-4 sm:grid-cols-2">
        {!currentUser?.staffProfile && can('multiDoctor') && <Field label={lang === 'ar' ? 'الطبيب المسؤول عن المريض' : 'Assigned clinician'} className="sm:col-span-2"><select className="input" value={form.assignedDoctorId} onChange={e => set('assignedDoctorId',e.target.value)}>{doctors.map(d => <option key={d.id} value={d.id}>{d.nameAr || d.name}</option>)}</select></Field>}
        <Field label={t('patient.name')} required className="sm:col-span-2">
          <input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} autoFocus />
        </Field>
        <Field label={t('patient.fileNo')}>
          <input className="input" value={form.fileNo} aria-invalid={!!conflict} onChange={(e) => set('fileNo', e.target.value)} placeholder={patient?.fileNo || (lang === 'ar' ? 'تلقائي' : 'Auto')} />
          {duplicate && <span role="alert" className="mt-1 block text-xs text-amber-800">{conflict
            ? (lang === 'ar' ? 'رقم الملف مستخدم. اختر رقمًا آخر.' : 'File number already in use. Choose another.')
            : (lang === 'ar' ? 'رقم قديم مكرر. تأكد من هوية المريض قبل تغييره.' : 'Existing duplicate. Verify the patient before changing it.')}</span>}
        </Field>
        <Field label={t('patient.phone')}>
          <input className="input" dir="ltr" value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="+962 7…" />
        </Field>
        <Field label={t('patient.gender')}>
          <Segmented
            value={form.gender}
            onChange={(v) => set('gender', v)}
            options={[
              { value: 'male', label: t('patient.male') },
              { value: 'female', label: t('patient.female') },
            ]}
          />
        </Field>
        <Field label={`${t('patient.dob')} ${age !== '' ? `· ${t('patient.age')}: ${age}` : ''}`}>
          <BirthDatePicker value={form.dob} onChange={(value) => set('dob', value)} disabled={saving} />
        </Field>
        <Field label={t('patient.occupation')}>
          <input className="input" value={form.occupation} onChange={(e) => set('occupation', e.target.value)} />
        </Field>
        <Field label={t('patient.address')}>
          <input className="input" value={form.address} onChange={(e) => set('address', e.target.value)} />
        </Field>
        <Field label={t('patient.complaint')} className="sm:col-span-2">
          <textarea disabled={!allowed('clinical.edit')} className="input min-h-[72px] resize-y" value={form.complaint} onChange={(e) => set('complaint', e.target.value)} />
        </Field>
      </fieldset>
    </Modal>
  )
}
