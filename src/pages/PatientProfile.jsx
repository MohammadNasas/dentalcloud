import { HelpButton } from '../components/TutorialHelp'
import { useState } from 'react'
import { useParams, useNavigate, Navigate } from 'react-router-dom'
import {
  ArrowLeft, ArrowRight, Pencil, FileDown, Trash2, Phone, MapPin, Briefcase,
  CalendarClock, CalendarPlus, Wallet, ClipboardList, Stethoscope, Grid3x3, Activity,
  Images, History, NotebookPen, FileSignature, ScanFace, Gift,
} from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import { useStore, PatientAccessScope } from '../context/StoreContext'
import { PatientAssignment } from '../components/ClinicProfiles'
import { Avatar, Badge, Segmented, Modal } from '../components/ui'
import PatientFormModal from '../components/PatientFormModal'
import FeatureLock from '../components/FeatureLock'
import HistoryForm from '../components/patient/HistoryForm'
import DentalChart from '../components/patient/DentalChart'
import PerioChart from '../components/patient/PerioChart'
import OrthodonticsPanel from '../components/patient/OrthodonticsPanel'
import TreatmentsPanel from '../components/patient/TreatmentsPanel'
import PaymentsPanel from '../components/patient/PaymentsPanel'
import ConsentForm from '../components/patient/ConsentForm'
import Gallery from '../components/patient/Gallery'
import Timeline from '../components/patient/Timeline'
import Overview from '../components/patient/Overview'
import { money, waLink } from '../lib/utils'
import { dayLabel, parseISO } from '../lib/dates'
import WhatsAppIcon from '../components/WhatsAppIcon'
import { useSaveAction } from '../lib/useSaveAction'
import PatientLoyalty from '../components/PatientLoyalty'
import AppointmentModal from '../components/AppointmentModal'

const TABS = [
  { id: 'overview', icon: ClipboardList, key: 'overview' },
  { id: 'loyalty', icon: Gift, key: 'loyalty', feature: 'appointments' },
  { id: 'history', icon: Stethoscope, key: 'history' },
  { id: 'chart', icon: Grid3x3, key: 'chart' },
  { id: 'orthodontics', icon: ScanFace, key: 'orthodontics', feature: 'orthodontics' },
  { id: 'perio', icon: Activity, key: 'perio', feature: 'perio' },
  { id: 'treatments', icon: NotebookPen, key: 'treatments' },
  { id: 'consent', icon: FileSignature, key: 'consent', feature: 'consent' },
  { id: 'payments', icon: Wallet, key: 'paymentsTab', feature: 'clinicBalances' },
  { id: 'gallery', icon: Images, key: 'gallery' },
  { id: 'timeline', icon: History, key: 'timeline' },
]

export default function PatientProfile() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { t, lang, isRTL } = useI18n()
  const store = useStore()
  const { getPatient, getDoctor, deletePatient, apptsForPatient, balanceForPatient, recordsForPatient, paymentsForPatient, clinic, can } = store
  const [requestedTab, setTab] = useState('overview')
  const [editOpen, setEditOpen] = useState(false)
  const [appointmentOpen, setAppointmentOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const { saving: deleting, runSave } = useSaveAction()

  const patient = getPatient(id)
  const Back = isRTL ? ArrowRight : ArrowLeft
  if (!patient) return <Navigate to="/patients" replace />

  const currency = clinic?.settings?.currency || 'JOD'
  const financeAllowed = store.canViewPatientFinance(patient)
  const bal = can('clinicBalances') && financeAllowed ? balanceForPatient(patient.id) : null
  const nextAppt = apptsForPatient(patient.id)
    .filter((a) => parseISO(a.start) >= new Date() && a.status === 'scheduled')
    .sort((a, b) => a.start.localeCompare(b.start))[0]

  const tabPermissions = { history:'clinical.view', chart:'treatments.view', orthodontics:'clinical.view', perio:'clinical.view', treatments:'treatments.view', consent:'consent.view', payments:'payments.view', gallery:'images.view', loyalty:'loyalty.view' }
  const visibleTabs = TABS.filter(tb => (!tabPermissions[tb.id] || store.allowed(tabPermissions[tb.id])) && (tb.id !== 'payments' || financeAllowed))
  const tab = visibleTabs.some(tb => tb.id === requestedTab) ? requestedTab : 'overview'
  const editable = store.canEditPatient(patient)

  const pName = lang === 'ar' ? (patient.nameAr || patient.name) : patient.name
  const clinicName = lang === 'ar' ? (clinic?.nameAr || clinic?.name) : clinic?.name
  const waMsg = nextAppt
    ? (lang === 'ar'
        ? `مرحباً ${pName}، تذكير بموعدك في ${clinicName || ''} يوم ${dayLabel(nextAppt.start, lang, t)}.`
        : `Hi ${pName}, a reminder of your appointment at ${clinicName || ''} on ${dayLabel(nextAppt.start, lang, t)}.`)
    : (lang === 'ar'
        ? `مرحباً ${pName}، من ${clinicName || ''}.`
        : `Hi ${pName}, from ${clinicName || ''}.`)

  async function doExport() {
    setExporting(true)
    try { const { exportPatient } = await import('../lib/wordExport'); await exportPatient(patient, { clinic, lang, getDoctor: store.getDoctor, recordsForPatient, paymentsForPatient, balanceForPatient }) }
    finally { setExporting(false) }
  }

  function doDelete() { return runSave(async () => {
    if (await deletePatient(patient.id)) { setDeleteOpen(false); navigate('/patients') }
  }) }

  return (
    <div className="space-y-5">
      <button onClick={() => navigate('/patients')} className="flex items-center gap-1.5 text-sm font-semibold text-ink-500 hover:text-brand-600">
        <Back size={16} /> {t('patient.patients')}
      </button>

      {/* Header card */}
      <div className="card overflow-hidden">
        <div className="h-2 bg-gradient-to-r from-brand-500 to-teal-400" />
        <div className="flex flex-wrap items-start gap-4 p-5">
          <Avatar name={patient.name} size={64} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-extrabold text-ink-800">{lang === 'ar' ? patient.nameAr || patient.name : patient.name}</h2>
              <Badge color="ink">#{patient.fileNo}</Badge>
              {patient.gender && <Badge color="brand">{t(`patient.${patient.gender}`)}</Badge>}
              {patient.age !== '' && <Badge color="ink">{patient.age} {lang === 'ar' ? 'سنة' : 'yrs'}</Badge>}
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-500">
              {patient.phone && (
                <span className="flex items-center gap-2">
                  <Phone size={14} /> <span dir="ltr">{patient.phone}</span>
                  <a href={waLink(patient.phone, waMsg)} target="_blank" rel="noopener noreferrer"
                    title="WhatsApp" aria-label="WhatsApp"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#25D366] text-white hover:opacity-90">
                    <WhatsAppIcon size={13} />
                  </a>
                  <a href={`tel:${patient.phone.replace(/\s/g, '')}`}
                    title={t('patient.call')} aria-label={t('patient.call')}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-brand-500 text-white hover:bg-brand-600">
                    <Phone size={13} />
                  </a>
                </span>
              )}
              {patient.occupation && <span className="flex items-center gap-1.5"><Briefcase size={14} /> {patient.occupation}</span>}
              {patient.address && <span className="flex items-center gap-1.5"><MapPin size={14} /> {patient.address}</span>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {can('appointments') && store.allowed('appointments.create') && <button onClick={() => setAppointmentOpen(true)} disabled={store.readOnly} className="btn-primary !py-2"><CalendarPlus size={15}/>{lang === 'ar' ? 'إضافة موعد' : 'Add appointment'}</button>}
            {can('appointments') && store.allowed('loyalty.view') && <button onClick={() => setTab('loyalty')} className="btn-outline !py-2"><Gift size={15} />{lang === 'ar' ? 'بطاقة الولاء' : 'Loyalty card'}</button>}
            {editable && store.allowed('patients.edit') && <button onClick={() => setEditOpen(true)} className="btn-outline !py-2"><Pencil size={15} /> {t('common.edit')}</button>}
            {store.allowed('patients.export') && <><button onClick={doExport} disabled={exporting} className="btn-outline !py-2"><FileDown size={15} /> Word</button><HelpButton id="28-export" /></>}
            {editable && store.allowed('patients.delete') && <button onClick={() => setDeleteOpen(true)} disabled={deleting || store.readOnly} aria-label={lang === 'ar' ? 'حذف ملف المريض' : 'Delete patient file'} className="btn-ghost !py-2 text-rose-500 hover:bg-rose-50"><Trash2 size={15} /></button>}
          </div>
        </div>

        {/* quick facts */}
        <div className="grid grid-cols-2 gap-px border-t border-ink-100 bg-ink-50 sm:grid-cols-3">
          <div className="bg-white px-5 py-3">
            <p className="text-xs font-semibold text-ink-400">{t('patient.nextAppointment')}</p>
            <p className="mt-0.5 font-bold text-ink-800">{nextAppt ? dayLabel(nextAppt.start, lang, t) : t('patient.noNext')}</p>
          </div>
          {bal && (
            <div className="bg-white px-5 py-3">
              <p className="text-xs font-semibold text-ink-400">{t('patient.balance')}</p>
              <p className={`mt-0.5 font-bold ${bal.debt > 0 ? 'text-rose-500' : 'text-emerald-600'}`}>
                {bal.unknown || bal.currencyMismatch ? (lang === 'ar' ? 'الرصيد السابق يحتاج مراجعة' : 'Review previous balance') : bal.debt > 0 ? money(bal.debt, currency) : bal.raw < 0 ? `${lang === 'ar' ? 'رصيد لصالحه' : 'Credit'} ${money(-bal.raw, currency)}` : t('pay.settled')}
              </p>
            </div>
          )}
          <div className="bg-white px-5 py-3">
            <p className="text-xs font-semibold text-ink-400">{t('patient.complaint')}</p>
            <p className="mt-0.5 line-clamp-1 font-bold text-ink-800">{patient.complaint || '—'}</p>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="-mx-1 flex gap-1 overflow-x-auto pb-1">
        {visibleTabs.map((tb) => {
          const locked = tb.feature && !can(tb.feature)
          return (
            <button
              key={tb.id}
              onClick={() => setTab(tb.id)}
              className={`flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold transition-all ${
                tab === tb.id ? 'bg-brand-600 text-white shadow-soft' : 'bg-white text-ink-500 hover:text-brand-600'
              }`}
            >
              <tb.icon size={16} /> {tb.id === 'loyalty' ? (lang === 'ar' ? 'بطاقة الولاء' : 'Loyalty card') : t(`patient.${tb.key}`)}
              {locked && <span className="text-amber-300">🔒</span>}
            </button>
          )
        })}
      </div>

      {can('multiDoctor') && !store.demoMode && <PatientAssignment patient={patient} />}
      {!editable && <p className="rounded-xl bg-sky-50 px-4 py-3 text-sm text-sky-900">{lang === 'ar' ? 'هذا الملف خارج نطاق التعديل لبروفايلك. يمكنك عرض الأقسام المسموحة لك.' : 'This file is outside your editing scope. You can view the sections allowed for your profile.'}</p>}
      {({ history:'04-history', orthodontics:'11-orthodontics', treatments:'08-treatments', consent:'12-consent', payments:'17-payments', gallery:'13-gallery', timeline:'14-timeline', loyalty:'40-loyalty-card' })[tab] && <div className="flex justify-end"><HelpButton id={({ history:'04-history', orthodontics:'11-orthodontics', treatments:'08-treatments', consent:'12-consent', payments:'17-payments', gallery:'13-gallery', timeline:'14-timeline', loyalty:'40-loyalty-card' })[tab]} /></div>}
      {/* Tab content */}
      <PatientAccessScope patient={patient}>
      <div className="page-enter" key={tab}>
        {tab === 'overview' && <Overview patient={patient} onTab={setTab} />}
        {tab === 'loyalty' && <FeatureLock feature="appointments"><PatientLoyalty key={patient.id} patient={patient} /></FeatureLock>}
        {tab === 'history' && <fieldset disabled={!editable || !store.allowed('clinical.edit') || store.readOnly}><HistoryForm patient={patient} /></fieldset>}
        {tab === 'chart' && <DentalChart patient={patient} />}
        {tab === 'orthodontics' && <fieldset disabled={!editable || !store.allowed('clinical.edit') || store.readOnly}><FeatureLock feature="orthodontics"><OrthodonticsPanel patient={patient} /></FeatureLock></fieldset>}
        {tab === 'perio' && <fieldset disabled={!editable || !store.allowed('clinical.edit') || store.readOnly}><FeatureLock feature="perio"><PerioChart patient={patient} /></FeatureLock></fieldset>}
        {tab === 'treatments' && <TreatmentsPanel patient={patient} />}
        {tab === 'consent' && <fieldset disabled={!editable || !store.allowed('consent.edit') || store.readOnly}><FeatureLock feature="consent"><ConsentForm patient={patient} /></FeatureLock></fieldset>}
        {tab === 'payments' && financeAllowed && <FeatureLock feature="clinicBalances"><PaymentsPanel patient={patient} /></FeatureLock>}
        {tab === 'gallery' && <Gallery patient={patient} />}
        {tab === 'timeline' && <Timeline patient={patient} />}
      </div>
      </PatientAccessScope>

      <PatientFormModal open={editOpen} onClose={() => setEditOpen(false)} patient={patient} />
      <AppointmentModal open={appointmentOpen} onClose={() => setAppointmentOpen(false)} defaultPatientId={patient.id} />
      <Modal helpId="44-delete-undo" open={deleteOpen} onClose={() => { if (!deleting) setDeleteOpen(false) }} size="sm"
        title={lang === 'ar' ? 'حذف ملف المريض؟' : 'Delete patient file?'}
        icon={<Trash2 size={19} className="text-rose-500" />}
        footer={<>
          <button autoFocus onClick={() => setDeleteOpen(false)} disabled={deleting} className="btn-outline">{t('common.cancel')}</button>
          <button onClick={doDelete} disabled={deleting} className="btn-primary !bg-rose-600 hover:!bg-rose-700">
            {deleting ? (lang === 'ar' ? 'جارٍ التنفيذ…' : 'Removing…') : (lang === 'ar' ? 'حذف الملف' : 'Delete file')}
          </button>
        </>}>
        <p className="font-bold text-ink-800">{pName}</p>
        <p className="mt-2 text-sm leading-7 text-ink-500">{lang === 'ar'
          ? 'سيُحذف ملف المريض وسجلات علاجاته ومواعيده ومدفوعاته وطلبات المختبر. ستظهر لك مهلة 10 ثوانٍ للتراجع قبل تنفيذ الحذف نهائياً.'
          : 'This deletes the patient file, treatments, appointments, payments and lab orders. You will have 10 seconds to undo before deletion is finalized.'}</p>
      </Modal>
    </div>
  )
}
