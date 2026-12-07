import { useEffect, useRef, useState } from 'react'
import { FolderOpen, ScanLine, RefreshCw, Check, ImageOff } from 'lucide-react'
import { Modal } from '../ui'
import { useStore } from '../../context/StoreContext'
import { useI18n } from '../../i18n/I18nContext'
import { savePatientImage } from '../../lib/media'
import { importXrayImage } from '../../lib/xrayImport'
import { toast } from '../anim'
import DicomReceiver from './DicomReceiver'

const messages = {
  pending_files: ['راجع الصور المعلّقة أو تجاهلها قبل تغيير المجلد.', 'Review or dismiss pending images before changing the folder.'],
  folder_too_large: ['المجلد كبير جدًا. اختَر مجلد تصدير مخصصًا للأشعة الجديدة.', 'This folder is too large. Choose a dedicated folder for new exports.'],
  folder_changed: ['مجلد التصدير غير متاح أو تغيّر مكانه. أعد توصيله.', 'The export folder moved or is unavailable. Reconnect it.'],
  different_patient: ['هذه الصورة قيد الحفظ لمريض آخر. افتح ملفه لإكمال الحفظ.', 'This image is already being saved to another patient. Open that patient to retry.'],
  file_changed: ['تغيّر الملف بعد استقباله. تجاهل النسخة القديمة وانتظر اكتمال التصدير الجديد.', 'The file changed after reception. Dismiss the old entry and wait for the new export.'],
  file_unavailable: ['ملف الصورة غير موجود في مجلد التصدير. أعده إلى مكانه ثم حاول.', 'The source image is missing. Restore it to the export folder and retry.'],
  scope_changed: ['تغيّر البروفايل أو ملف المريض. أغلق النافذة وافتحها من جديد.', 'The profile or patient changed. Close and reopen this window.'],
  encryption_unavailable: ['تعذّر تأمين بيانات الاستقبال على الجهاز. تحقق من إعدادات حساب النظام.', 'Secure local storage is unavailable. Check the operating-system account settings.'],
  state_unavailable: ['تعذّرت قراءة إعدادات الاستقبال المحفوظة على هذا الجهاز.', 'Saved receiver settings could not be read on this device.'],
  invalid_image: ['الصورة غير قابلة للعرض. أعد تصديرها من برنامج الأشعة.', 'This image cannot be displayed. Export it again from the imaging software.'],
}

export default function XrayReceiver({ patient, onClose }) {
  const { clinic, currentUser, readOnly, canViewPatientFinance, updatePatient, allowed: hasAccess } = useStore()
  const { lang } = useI18n()
  const ar = lang === 'ar', bridge = window.dentalXray
  const patientName = ar ? patient.nameAr || patient.name : patient.name || patient.nameAr
  const text = (a, b) => ar ? a : b
  const allowed = !readOnly && hasAccess('images.manage')
  const key = `${clinic?.id}:${currentUser?.id}:${patient.id}:${allowed}`
  const current = useRef(key); current.current = key
  const session = useRef(null), working = useRef(false)
  const [state, setState] = useState({ pending: [] })
  const [selected, setSelected] = useState(null)
  const [preview, setPreview] = useState(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [source,setSource]=useState('folder')
  const [dicomSetup,setDicomSetup]=useState(null)
  const item = state.pending.find(p => p.id === selected)
  const errorText = messages[error]?.[ar ? 0 : 1] || text('تعذّر إكمال العملية. تحقق من الاتصال والمجلد ثم أعد المحاولة؛ الصورة الأصلية لم تُحذف.', 'Could not complete this step. Check the connection and folder, then retry; the source image was not deleted.')
  function checked(value) { if (value?.error) throw Error(value.error); return value }

  useEffect(() => {
    let active = true, timer, nativeSession
    const valid = () => active && current.current === key
    setReady(false); setPreview(null); setState({ pending: [] }); setSelected(null); setError('')
    if (!bridge || !allowed) return
    const poll = async () => {
      try {
        if (valid() && !working.current) {
          const result = checked(await bridge.scan(nativeSession))
          if (valid()) setState(result)
        }
      } catch (e) { if (valid()) setError(e.message) }
      finally { if (valid()) timer = setTimeout(poll, 3000) }
    }
    ;(async () => {
      try {
        const result = checked(await bridge.open({ clinicId: clinic.id, userId: currentUser.id }))
        nativeSession = result.session
        if (!valid()) { await bridge.close(nativeSession); return }
        session.current = nativeSession; setState(result); setDicomSetup(result.dicom); setReady(true); poll()
      } catch (e) { if (valid()) setError(e.message) }
    })()
    return () => { active = false; clearTimeout(timer); session.current = null; if (nativeSession) bridge.close(nativeSession).catch(() => {}) }
  }, [key, bridge])

  useEffect(() => {
    let active = true
    setPreview(null); setConfirmed(false)
    if (!item || (item.patientId && item.patientId !== patient.id) || !session.current) return
    const requestedKey = key
    ;(async () => {
      try {
        const image = checked(await bridge.read(session.current, item.id, patient.id))
        const decoded = new Image(); decoded.src = image.dataUrl
        try { await decoded.decode() } catch { throw Error('invalid_image') }
        if (active && current.current === requestedKey) setPreview({ id: item.id, dataUrl: image.dataUrl })
      } catch (e) { if (active && current.current === requestedKey) setError(e.message) }
    })()
    return () => { active = false }
  }, [selected, key, item?.patientId])

  async function action(fn) {
    if (working.current || !allowed || !session.current) return
    working.current = true; setBusy(true); setError('')
    const requestKey = key
    try { await fn(() => current.current === requestKey && Boolean(session.current)) }
    catch (e) { if (current.current === requestKey) setError(e.message) }
    finally { working.current = false; if (current.current === requestKey) setBusy(false) }
  }
  const choose = () => action(async valid => {
    const result = checked(await bridge.chooseFolder(session.current))
    if (valid()) setState(result)
  })
  const save = () => action(async valid => {
    if (!confirmed || !item || preview?.id !== item.id) return
    await importXrayImage({ bridge, session: session.current, item, patientId: patient.id, clinicId: clinic.id,
      saveImage: savePatientImage, updatePatient, isCurrent: valid })
    if (valid()) {
      setState(checked(await bridge.scan(session.current))); setSelected(null); setPreview(null); setConfirmed(false)
      toast(text('تم حفظ الأشعة في ملف المريض', 'X-ray saved to the patient file'))
    }
  })
  const ignore = () => action(async valid => {
    const result = checked(await bridge.ignore(session.current, item.id))
    if (valid()) { setState(result); setSelected(null); setPreview(null) }
  })
  return <Modal open onClose={busy ? undefined : onClose} title={text('استقبال أشعة', 'Receive X-rays')} size="lg" icon={<ScanLine size={20} className="text-brand-600" />}>
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 rounded-xl bg-brand-50 px-4 py-3">
        <div><p className="text-xs text-brand-700">{text('ملف المريض المحدد', 'Selected patient')}</p><p className="font-bold text-ink-900">{patientName} <span className="text-sm text-ink-500">#{patient.fileNo}</span></p></div>
        <span className="chip bg-white text-brand-700">{text('حفظ الملف الأصلي', 'Original preserved')}</span>
      </div>
      {!!bridge?.dicomStudies&&<div className="flex gap-2"><button type="button" disabled={busy} className={source==='folder'?'btn-primary':'btn-outline'} onClick={()=>setSource('folder')}>{text('مجلد التصدير','Export folder')}</button><button type="button" disabled={busy} className={source==='dicom'?'btn-primary':'btn-outline'} onClick={()=>setSource('dicom')}>DICOM / CBCT</button></div>}
      {source==='dicom' ? ready&&<DicomReceiver patient={patient} session={session.current} initial={dicomSetup} onBusy={value=>{working.current=value;setBusy(value)}}/> : <>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-outline" onClick={choose} disabled={!ready || busy || !allowed}><FolderOpen size={16}/>{state.folder ? text('تغيير المجلد', 'Change folder') : text('اختيار مجلد التصدير', 'Choose export folder')}</button>
        <span className="min-w-0 flex-1 truncate text-xs text-ink-500" dir="ltr" title={state.folder || ''}>{state.folder || text('اختر المجلد الذي يحفظ فيه برنامج الأشعة الصور.', 'Select the folder where your imaging software exports images.')}</span>
      </div>
      <p className="text-xs leading-6 text-ink-500">{text('اترك النافذة مفتوحة ثم صدّر الصورة من برنامج الأشعة. الصور الجديدة تظهر للمراجعة؛ الصور الموجودة قبل اختيار المجلد لا تُستورد. يدعم JPG وPNG وWebP حتى 10 MB. للفحوصات الكاملة اختر DICOM / CBCT.', 'Keep this window open and export from the imaging software. New images appear for review; existing images are skipped on initial setup. Supports JPG, PNG and WebP up to 10 MB. For complete studies, select DICOM / CBCT.')}</p>
      {!!(state.unsupported || state.oversized || state.full) && <p role="status" className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">{text('بعض الملفات غير مدعومة أو أكبر من 10 MB، أو قائمة الانتظار ممتلئة. صدّر صورة مدعومة وراجع الصور المعلّقة.', 'Some files are unsupported, exceed 10 MB, or the queue is full. Export a supported image and review the pending items.')}</p>}
      <div className="grid gap-3 sm:grid-cols-[210px_1fr]">
        <div className="max-h-52 space-y-2 overflow-y-auto rounded-xl border border-ink-100 p-2">
          <p className="px-2 py-1 text-xs font-bold text-ink-500">{text('بانتظار المراجعة', 'Awaiting review')} ({state.pending.length})</p>
          {state.pending.map(p => <button key={p.id} type="button" disabled={busy} onClick={() => { setSelected(p.id); setError('') }} className={`w-full rounded-lg border p-3 text-start text-xs ${selected === p.id ? 'border-brand-300 bg-brand-50' : 'border-transparent hover:bg-ink-50'}`}>
            <span className="block truncate font-semibold" dir="auto" title={p.name}>{p.name}</span><span className="mt-1 block text-ink-400">{(p.size / 1024 / 1024).toFixed(1)} MB</span>
            {p.patientId && <span className="mt-1 block text-amber-700">{p.patientId === patient.id ? text('إعادة محاولة الحفظ', 'Retry save') : text('مرتبطة بمريض آخر', 'Assigned to another patient')}</span>}
          </button>)}
          {!state.pending.length && <p className="p-3 text-xs leading-6 text-ink-400">{state.folder ? text('بانتظار صورة جديدة… يمكنك ترك برنامج الأشعة أمامك والرجوع هنا بعد التصدير.', 'Waiting for a new image… Export in the imaging software, then return here.') : text('ابدأ باختيار مجلد التصدير.', 'Choose the export folder to begin.')}</p>}
        </div>
        <div className="flex h-52 items-center justify-center overflow-hidden rounded-xl bg-ink-900 p-3">
          {preview?.id === selected ? <img src={preview.dataUrl} alt={text('معاينة الأشعة قبل ربطها بالمريض', 'X-ray preview before patient assignment')} className="max-h-full max-w-full object-contain"/> : <div className="text-center text-sm text-white/60"><ImageOff size={28} className="mx-auto mb-3"/>{item?.patientId && item.patientId !== patient.id ? text('افتح ملف المريض المرتبطة به الصورة.', 'Open the patient this image is assigned to.') : item ? text('جاري تجهيز المعاينة…', 'Preparing preview…') : text('اختر صورة لمعاينتها', 'Select an image to preview')}</div>}
        </div>
      </div>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{errorText}</p>}
      {item && <div className="space-y-3 border-t border-ink-100 pt-3">
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-teal-600" checked={confirmed} disabled={busy || preview?.id !== item.id} onChange={e => setConfirmed(e.target.checked)}/><span>{text('تأكدت أن هذه الأشعة تخص', 'I verified this X-ray belongs to')} <strong>{patientName}</strong>. {text('لا نطابق المريض بالاسم أو باسم الصورة تلقائيًا.', 'Patient identity is not inferred from the filename.')}</span></label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-outline" disabled={busy} onClick={ignore}>{text('تجاهل الصورة', 'Dismiss image')}</button>
          <button type="button" className="btn-primary" disabled={busy || !allowed || !confirmed || preview?.id !== item.id} onClick={save}>{busy ? <RefreshCw size={16} className="animate-spin"/> : <Check size={16}/>} {busy ? text('جاري الحفظ…', 'Saving…') : text('حفظ في ملف المريض', 'Save to patient file')}</button>
        </div>
      </div>}
      <p className="text-[11px] text-ink-400">{text('الأصل يبقى في مجلد التصدير. عند فشل الحفظ تبقى الصورة معلّقة للمحاولة مجددًا. عند إغلاق النافذة يتوقف فحص المجلد.', 'Source files stay in the export folder. Failed saves remain pending for retry. Closing this window pauses folder scanning.')}</p>
      </>}
    </div>
  </Modal>
}
