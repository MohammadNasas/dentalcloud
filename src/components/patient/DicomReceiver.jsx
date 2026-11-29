import { useEffect, useRef, useState } from 'react'
import { Radio, Settings2, RefreshCw, Check } from 'lucide-react'
import { useStore } from '../../context/StoreContext'
import { useI18n } from '../../i18n/I18nContext'
import { savePatientImage } from '../../lib/media'
import * as media from '../../lib/dicomMedia'
import { importDicomStudy } from '../../lib/dicomImport'
import { toast } from '../anim'

const errors = {
  invalid_dicom_settings: ['تحقق من عنوان الجهاز، واسم AE، والمنفذ بين 1024 و65535.', 'Check the device IP, AE title and port (1024–65535).'],
  dicom_runtime_missing: ['اختر برنامج Orthanc المثبّت على الكمبيوتر أولًا.', 'Select the Orthanc executable installed on this computer first.'],
  dicom_start_failed: ['تعذر تشغيل الاستقبال. قد يكون المنفذ مستخدمًا أو برنامج Orthanc غير متوافق.', 'Receiver could not start. The port may be busy or Orthanc may be incompatible.'],
  dicom_storage_unavailable: ['تعذر رفع الفحص. تحقق من الإنترنت وتجهيز تخزين DICOM. الأصول محفوظة محليًا؛ أعد المحاولة لاستكمال الرفع.', 'Upload failed. Check your connection and DICOM storage setup. Originals remain local; retry to resume.'],
  dicom_study_changed: ['وصلت صور جديدة للفحص أو لم ينتهِ الإرسال. انتظر اكتمال التصدير وراجع العدد ثم أعد الحفظ.', 'More images arrived or reception is unfinished. Wait for export to finish, check the count, then save again.'],
  different_patient: ['هذا الفحص مرتبط بمريض آخر. افتح ملفه لإكمال الحفظ.', 'This study is assigned to another patient. Open their file to continue.'],
  dicom_study_too_large: ['يتجاوز الفحص حدود الاستقبال: 2 GB للفحص، 512 MB للملف، أو 10,000 شريحة. الأصل يبقى محفوظًا في جهاز الأشعة.', 'Study exceeds receiver limits: 2 GB per study, 512 MB per file or 10,000 frames. Source data stays in the imaging system.'],
  scope_changed: ['تغيّر البروفايل أو المريض، أو تم إيقاف العملية. أعد فتح الاستقبال لاستكمالها.', 'Profile/patient changed or transfer was paused. Reopen the receiver to resume.'],
  invalid_image: ['تعذر فك ترميز إحدى الصور. لم نعتبر الفحص محفوظًا؛ تحقق من صيغة التصدير أو مكونات Orthanc.', 'A frame could not be decoded. The study is not marked saved; check its transfer syntax or Orthanc codecs.'],
}
export default function DicomReceiver({ patient, session, initial, onBusy }) {
  const {clinic,currentUser,readOnly,canViewPatientFinance,updatePatient}=useStore()
  const {lang}=useI18n(), ar=lang==='ar', text=(a,b)=>ar?a:b, bridge=window.dentalXray
  const [settings,setSettings]=useState(initial?.settings || {sourceHost:'',sourceAet:'',port:11112})
  const [configured,setConfigured]=useState(!!initial?.configured)
  const [state,setState]=useState({running:false,pending:[]})
  const [selected,setSelected]=useState(null), [preview,setPreview]=useState(null)
  const [confirmed,setConfirmed]=useState(false), [busy,setBusy]=useState(false), [error,setError]=useState('')
  const [progress,setProgress]=useState(null)
  const [cursor,setCursor]=useState(0)
  const alive=useRef(true), working=useRef(false), cancelled=useRef(false)
  const key=`${clinic?.id}:${currentUser?.id}:${patient.id}:${!readOnly && canViewPatientFinance(patient)}`
  const current=useRef(key); current.current=key
  const item=state.pending.find(i=>i.id===selected)
  const checked=value=>{if(value?.error)throw Error(value.error);return value}
  useEffect(()=>{alive.current=true; return()=>{alive.current=false; cancelled.current=true; bridge.stopDicom(session).catch(()=>{});onBusy(false)}},[session])
  useEffect(()=>{
    if (!state.running) return
    let active=true,timer
    const poll=async()=>{
      try { if(!working.current){const result=checked(await bridge.dicomStudies(session,cursor));if(active)setState(result)} }
      catch(e){if(active)setError(e.message)}
      finally {if(active)timer=setTimeout(poll,3000)}
    }
    poll();return()=>{active=false;clearTimeout(timer)}
  },[state.running,session,cursor])
  useEffect(()=>{
    let active=true
    setPreview(null);setConfirmed(false)
    if (item?.firstInstance) bridge.previewDicom(session,item.firstInstance,0).then(checked).then(result=>{if(active)setPreview(result.dataUrl)}).catch(e=>{if(active)setError(e.message)})
    return()=>{active=false}
  },[selected,item?.snapshot,session])
  async function act(fn){
    if(working.current || readOnly || !canViewPatientFinance(patient))return
    const requestKey=key
    const valid=()=>alive.current && current.current===requestKey && !cancelled.current
    working.current=true;cancelled.current=false;setBusy(true);setError('');onBusy(true)
    try{await fn(valid)}catch(e){if(alive.current)setError(e.message)}
    finally{working.current=false;onBusy(false);if(alive.current){setBusy(false);setProgress(null)}}
  }
  const start=()=>act(async valid=>{const result=checked(await bridge.startDicom(session,settings));if(valid()){setCursor(0);setState({...result,pending:[]})}})
  const configure=()=>act(async valid=>{const result=checked(await bridge.chooseDicomRuntime(session));if(valid()&&result.configured)setConfigured(true)})
  const stop=()=>act(async valid=>{checked(await bridge.stopDicom(session));if(valid())setState({running:false,pending:[]})})
  const save=()=>act(async valid=>{
    if(!confirmed || !item?.stable || item.error)return
    setProgress({done:0,total:0})
    await importDicomStudy({bridge,session,item,patientId:patient.id,clinicId:clinic.id,media,saveImage:savePatientImage,updatePatient,isCurrent:valid,onProgress:p=>{if(valid())setProgress(p)}})
    if(valid()){
      setState(checked(await bridge.dicomStudies(session,cursor)));setSelected(null);setPreview(null);setConfirmed(false)
      toast(text('تم حفظ الفحص بكل ملفاته وشرائحه','Study saved with all files and frames'))
    }
  })
  return <div className="space-y-3">
    {!state.running ? <div className="rounded-xl border border-ink-100 p-4 space-y-3">
      <h3 className="font-bold text-ink-800 flex items-center gap-2"><Settings2 size={17}/>{text('ربط جهاز الأشعة','Connect imaging device')}</h3>
      <p className="text-xs leading-6 text-ink-500">{text('مرة واحدة: اختر Orthanc المثبّت، ثم أدخل بيانات الكمبيوتر أو الجهاز الذي يرسل الأشعة عبر DICOM. يعمل أيضًا مع CBCT متعدد الصور والشرائح.','One-time setup: select installed Orthanc, then enter the DICOM sender details. Multi-instance and multi-frame CBCT studies are supported.')}</p>
      <button type="button" className="btn-outline text-xs" disabled={busy} onClick={configure}>{configured?text('تغيير برنامج الاستقبال','Change receiver executable'):text('اختيار Orthanc','Select Orthanc')}</button>
      <details className="text-xs leading-6 text-ink-500"><summary className="cursor-pointer font-semibold">{text('خطوات الربط لأول مرة','First-time setup steps')}</summary>
        <ol className="list-decimal ps-5 space-y-1 mt-2">
          <li>{text('ثبّت Orthanc على كمبيوتر DentalCloud واختر ملف تشغيله هنا.','Install Orthanc on the DentalCloud computer and select its executable here.')} <a className="text-brand-700 underline" href="https://www.orthanc-server.com/download.php" target="_blank" rel="noreferrer">{text('التنزيل الرسمي','Official download')}</a></li>
          <li>{text('أدخل IP واسم AE الموجودين في إعدادات DICOM ببرنامج الأشعة، ثم ابدأ الاستقبال.','Enter the sender IP and AE title from the imaging software’s DICOM settings, then start the receiver.')}</li>
          <li>{text('أضف وجهة إرسال في برنامج الأشعة باستخدام عنوان هذا الكمبيوتر واسم DENTALCLOUD والمنفذ الظاهر. إذا طلب النظام سماح جدار الحماية، استخدم شبكة العيادة الخاصة فقط.','Add a destination in the imaging software using this computer’s address, DENTALCLOUD and the displayed port. If prompted by the firewall, allow only the private clinic network.')}</li>
          <li>{text('أرسل الفحص، راجع هوية المريض وعدد الصور، ثم احفظه. إذا لم يدعم الجهاز DICOM استخدم تبويب مجلد التصدير.','Send a study, verify the patient and image count, then save. If the device does not support DICOM, use the export folder tab.')}</li>
        </ol>
      </details>
      <div className="grid gap-3 sm:grid-cols-3">
        {[['sourceHost',text('IP جهاز الأشعة','Device IP'),'192.168.1.20'],['sourceAet',text('اسم AE المرسل','Sender AE title'),'XRAY'],['port',text('منفذ الاستقبال','Receiver port'),'11112']].map(([field,label,placeholder])=><label key={field} className="text-xs text-ink-600">{label}<input className="mt-1 w-full rounded-lg border border-ink-200 p-2" dir="ltr" value={settings[field]} placeholder={placeholder} disabled={busy} onChange={e=>setSettings({...settings,[field]:e.target.value})}/></label>)}
      </div>
      <button type="button" className="btn-primary" disabled={busy||!configured} onClick={start}>{busy?<RefreshCw className="animate-spin" size={16}/>:<Radio size={16}/>}{text('بدء الاستقبال','Start receiver')}</button>
    </div>:<>
      <div className="rounded-xl bg-brand-50 p-3 text-xs leading-6 text-brand-900 flex flex-wrap justify-between gap-2">
        <div><strong>{text('الاستقبال جاهز','Receiver ready')} · AE: DENTALCLOUD · {text('المنفذ','Port')}: {state.settings?.port}</strong><p dir="auto">{text('عنوان هذا الكمبيوتر لإضافته في جهاز الأشعة: ','This computer address for the imaging device: ')}{settings.sourceHost==='127.0.0.1'?'127.0.0.1':state.addresses?.join(' / ')}</p></div>
        <button className="btn-outline text-xs" type="button" disabled={busy} onClick={stop}>{text('إيقاف','Stop')}</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-[210px_1fr]">
        <div className="max-h-48 overflow-y-auto rounded-xl border border-ink-100 p-2 space-y-2">
          {!state.pending.length&&<p className="p-3 text-xs leading-6 text-ink-400">{text('أرسل الفحص من برنامج الأشعة. سيظهر هنا باسم المريض ورقم ملفه للمراجعة.','Send a study from the imaging software. Its patient name and ID appear here for review.')}</p>}
          {state.pending.map(p=><button type="button" key={p.id} disabled={busy} onClick={()=>{setSelected(p.id);setError('')}} className={`w-full rounded-lg p-3 text-start text-xs ${p.id===selected?'bg-brand-50 border border-brand-300':'bg-ink-50'}`}>
            <strong className="block truncate">{p.patientName||p.name}</strong><span className="block mt-1" dir="auto">ID: {p.dicomPatientId||'—'} · {p.instanceCount} {text('ملف','files')}</span>
            <span className="block mt-1 text-ink-500">{p.error?text('تجاوز الحدود','Limit exceeded'):p.stable?text('جاهز للمراجعة','Ready to review'):text('جاري الاستقبال…','Receiving…')}</span>
          </button>)}
        </div>
        <div className="h-48 rounded-xl bg-ink-900 flex items-center justify-center p-2">{preview?<img src={preview} alt={text('معاينة الفحص','Study preview')} className="max-h-full max-w-full object-contain"/>:<p className="text-xs text-white/60">{text('معاينة الفحص المحدد','Selected study preview')}</p>}</div>
      </div>
      {(state.more || cursor > 0) && <div className="flex gap-3 text-xs">
        {cursor > 0 && <button className="btn-ghost" disabled={busy} onClick={()=>{setCursor(0);setSelected(null)}}>{text('أول القائمة','First page')}</button>}
        {state.more && <button className="btn-ghost" disabled={busy} onClick={()=>{setCursor(state.nextCursor);setSelected(null)}}>{text('فحوصات أخرى','More studies')}</button>}
      </div>}
      {item&&<div className="space-y-2 text-xs leading-6">
        <p className="text-ink-500">{text('رقم المريض داخل الأشعة','Patient ID in imaging')}: <strong dir="auto">{item.dicomPatientId||'—'}</strong> · {text('رقم الملف المفتوح','Open file number')}: <strong>{patient.fileNo}</strong></p>
        {item.dicomPatientId!==String(patient.fileNo)&&<p className="text-amber-700">{text('الرقمان مختلفان؛ تحقق من هوية المريض قبل الحفظ.','The IDs differ; verify patient identity before saving.')}</p>}
        {item.patientId&&item.patientId!==patient.id?<p className="text-rose-600">{text('مرتبط بمريض آخر؛ افتح ملفه لإكمال الحفظ.','Assigned to another patient; open their file to continue.')}</p>:<>
          <label className="flex gap-2 items-start"><input type="checkbox" className="mt-1 accent-teal-600" checked={confirmed} disabled={busy||!item.stable||!!item.error} onChange={e=>setConfirmed(e.target.checked)}/><span>{text('تأكدت أن الفحص يخص هذا المريض وأن جهاز الأشعة أنهى إرسال جميع الصور.','I verified this patient’s identity and that the imaging device finished sending every image.')}</span></label>
          <button className="btn-primary" disabled={busy||!confirmed||!item.stable||!!item.error} onClick={save}><Check size={16}/>{text('حفظ الفحص كاملًا','Save complete study')}</button>
        </>}
      </div>}
    </>}
    {progress&&<div className="space-y-2 text-xs"><p>{progress.total?`${Math.min(100,Math.round(progress.done/progress.total*100))}%`:text('تجهيز الملفات…','Preparing files…')} · {text('حفظ الأصل والشرائح','Saving originals and frames')}</p><div className="h-1.5 bg-ink-100 rounded-full overflow-hidden"><div className="h-full bg-brand-500 transition-all" style={{width:`${progress.total?progress.done/progress.total*100:0}%`}}/></div><button type="button" className="text-ink-500 underline" onClick={()=>{cancelled.current=true}}>{text('إيقاف مؤقت؛ الاستكمال لاحقًا','Pause and resume later')}</button></div>}
    {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-xs leading-6 text-rose-700">{errors[error]?.[ar?0:1]||text('تعذّر إكمال العملية. الأصل محفوظ محليًا؛ تحقق من الإعدادات وأعد المحاولة.','Operation failed. Originals remain local; check the setup and retry.')}</p>}
    <p className="text-[11px] leading-5 text-ink-400">{text('تظهر معاينات للشرائح؛ ملفات DICOM الأصلية تبقى محفوظة للتحميل. إغلاق النافذة يوقف استقبال الجهاز.','Frames are shown as previews; original DICOM files remain available for download. Closing this window stops device reception.')}</p>
  </div>
}
