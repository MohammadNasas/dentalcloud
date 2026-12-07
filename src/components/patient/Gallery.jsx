import { useEffect, useState, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Upload, Trash2, Images, X, Scan, ImageOff, RefreshCw } from 'lucide-react'
import { useI18n } from '../../i18n/I18nContext'
import { useStore } from '../../context/StoreContext'
import { savePatientImage, loadPatientImage, deletePatientImage, fileToResizedDataURL } from '../../lib/media'
import { genId } from '../../lib/db'
import { EmptyState, Segmented } from '../ui'
import { toast } from '../anim'
import { fmtDate } from '../../lib/dates'
import { cx } from '../../lib/utils'
import XrayReceiver from './XrayReceiver'
import DicomStudyViewer from './DicomStudyViewer'
import { deleteDicomStudy } from '../../lib/dicomMedia'

const CATEGORIES = {
  before: { en: 'Before', ar: 'قبل' },
  during: { en: 'During', ar: 'خلال' },
  after: { en: 'After', ar: 'بعد' },
  xray: { en: 'X-ray', ar: 'أشعة' },
  other: { en: 'Other', ar: 'أخرى' },
}

export default function Gallery({ patient }) {
  const { t, lang, L } = useI18n()
  const { updatePatient, can, clinic, mode, readOnly, canViewPatientFinance, currentUser, allowed } = useStore()
  const [receiverOpen, setReceiverOpen] = useState(false)
  const [studyOpen,setStudyOpen]=useState(null)
  const canReceive = !readOnly && allowed('images.manage')
  const fullGallery = can('photos') // Pro: before/during/after/x-ray. Else: a single X-ray box.
  const photos = patient.photos || []
  const [urls, setUrls] = useState({})
  const [category, setCategory] = useState(fullGallery ? 'before' : 'xray')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [lightbox, setLightbox] = useState(null)
  const [loadState, setLoadState] = useState({})
  const [reloadToken, setReloadToken] = useState(0)
  const [uploadError, setUploadError] = useState('')
  const attemptedRef = useRef(new Set())
  const fileRef = useRef()
  const busyRef = useRef(false)

  useEffect(() => {
    let active = true
    const currentIds = new Set(photos.map((p) => p.id))
    for (const id of attemptedRef.current) {
      if (!currentIds.has(id)) attemptedRef.current.delete(id)
    }

    for (const photo of photos) {
      if (urls[photo.id] || attemptedRef.current.has(photo.id)) continue
      attemptedRef.current.add(photo.id)
      setLoadState((s) => ({ ...s, [photo.id]: 'loading' }))
      ;(async () => {
        try {
          const result = await loadPatientImage(photo, { clinicId: clinic?.id, patientId: patient.id })
          if (!active) return
          if (result.dataUrl) {
            setUrls((u) => ({ ...u, [photo.id]: result.dataUrl }))
            setLoadState((s) => ({ ...s, [photo.id]: 'ready' }))
            if (result.error && mode === 'cloud') {
              setUploadError(lang === 'ar'
                ? 'إحدى الصور ظاهرة من هذا الجهاز، لكن تعذرت مزامنتها مع السحابة. تحقق من الإنترنت وإعداد تخزين الصور.'
                : 'An image is available on this device, but could not sync to the cloud. Check the connection and image-storage setup.')
            }
          } else {
            const missing = !photo.storagePath && /not found|404|does not exist/i.test(`${result.error?.message || ''} ${result.error?.statusCode || ''}`)
            setLoadState((s) => ({ ...s, [photo.id]: missing ? 'missing' : 'error' }))
          }

          // Persist the path discovered during a legacy-image migration.
          if (result.storagePath && result.storagePath !== photo.storagePath) {
            updatePatient(patient.id, (latest) => ({
              photos: (latest.photos || []).map((p) => p.id === photo.id ? { ...p, storagePath: result.storagePath } : p),
            }))
          }
        } catch (error) {
          console.error('Failed to load patient image:', error)
          if (active) setLoadState((s) => ({ ...s, [photo.id]: 'error' }))
        }
      })()
    }
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patient.id, photos, clinic?.id, reloadToken])

  useEffect(() => {
    setUrls({})
    setLoadState({})
    attemptedRef.current.clear()
  }, [patient.id])

  async function onFiles(files) {
    if (readOnly || !allowed('images.manage')) return
    if (busyRef.current) return
    const images = files.filter((f) => f.type.startsWith('image/'))
    if (!images.length) return
    busyRef.current = true
    setBusy(true)
    setUploadError('')
    setProgress({ done: 0, total: images.length })
    try {
      const next = []
      let added = 0
      for (const file of images) {
        try {
          const dataUrl = await fileToResizedDataURL(file)
          const id = genId('img')
          const storagePath = await savePatientImage(id, dataUrl, { clinicId: clinic?.id, patientId: patient.id })
          setUrls((u) => ({ ...u, [id]: dataUrl }))
          next.push({ id, category, caption: '', date: new Date().toISOString(), ...(storagePath ? { storagePath } : {}) })
          added++
        } catch (err) {
          console.error('Failed to process image:', err)
          const storageMissing = mode === 'cloud' && /bucket|not found|404/i.test(`${err?.message || ''} ${err?.code || ''}`)
          setUploadError(storageMissing
            ? (lang === 'ar' ? 'تخزين الصور السحابي غير مفعّل بعد. شغّل إعداد تخزين الصور ثم حاول مرة أخرى.' : 'Cloud image storage is not enabled yet. Run the image-storage setup, then try again.')
            : (lang === 'ar' ? 'فشل رفع إحدى الصور. تحقق من الإنترنت وحاول مرة أخرى.' : 'Failed to upload an image. Check your connection and try again.'))
        }
        setProgress((p) => ({ ...p, done: p.done + 1 }))
      }
      if (added > 0) {
        const saved = await updatePatient(patient.id, (latest) => ({ photos: [...(latest.photos || []), ...next] }))
        if (saved) toast(lang === 'ar' ? `تم رفع ${added} صورة` : `Uploaded ${added} image${added > 1 ? 's' : ''}`)
      }
    } catch (err) {
      console.error('Gallery upload error:', err)
      setUploadError(lang === 'ar' ? 'حدث خطأ أثناء الرفع' : 'Upload error, please try again')
    } finally { busyRef.current = false; setBusy(false); setProgress({ done: 0, total: 0 }) }
  }

  function onDrop(e) {
    e.preventDefault()
    const files = [...(e.dataTransfer?.files || [])]
    if (files.length) onFiles(files)
  }

  async function remove(photo) {
    if (readOnly || !allowed('images.manage')) return
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      // Keep the stored image intact until its removal from the patient record
      // is confirmed; a failed metadata save must not leave a broken image.
      const saved = await updatePatient(patient.id, (latest) => ({ photos: (latest.photos || []).filter((p) => p.id !== photo.id) }))
      if (!saved) return
      await deletePatientImage(photo, { clinicId: clinic?.id, patientId: patient.id })
      if (photo.dicom) await deleteDicomStudy(photo,{clinicId:clinic?.id,patientId:patient.id})
      setUrls((u) => { const next = { ...u }; delete next[photo.id]; return next })
      attemptedRef.current.delete(photo.id)
    } catch (error) {
      console.error('Failed to delete patient image:', error)
      setUploadError(lang === 'ar' ? 'تعذر حذف الصورة، حاول مرة أخرى.' : 'Could not delete the image. Please try again.')
    } finally { busyRef.current = false; setBusy(false) }
  }

  function retryLoad(id) {
    attemptedRef.current.delete(id)
    setLoadState((s) => ({ ...s, [id]: 'loading' }))
    setReloadToken((n) => n + 1)
  }

  const groups = (fullGallery ? ['before', 'during', 'after', 'xray', 'other'] : ['xray']).map((c) => ({ c, items: photos.filter((p) => p.category === c) })).filter((g) => g.items.length)

  return (
    <div className="space-y-4">
      <div className="card p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          {fullGallery ? (
            <Segmented value={category} onChange={setCategory} size="sm"
              options={Object.entries(CATEGORIES).map(([k, v]) => ({ value: k, label: L(v) }))} />
          ) : (
            <span className="chip bg-brand-50 text-brand-700"><Scan size={13} /> {lang === 'ar' ? 'أشعة' : 'X-ray'}</span>
          )}
          <input ref={fileRef} type="file" accept="image/*" multiple hidden
            onChange={(e) => { if (e.target.files?.length) { onFiles([...e.target.files]); e.target.value = '' } }} />
          {window.dentalXray && <button type="button" onClick={() => setReceiverOpen(true)} disabled={busy || !canReceive} className="btn-outline"><Scan size={16}/>{lang === 'ar' ? 'استقبال أشعة' : 'Receive X-rays'}</button>}
          <button onClick={() => fileRef.current?.click()} disabled={busy || readOnly || !allowed('images.manage')} className="btn-primary ms-auto">
            <Upload size={16} /> {busy ? (lang === 'ar' ? 'جاري الرفع…' : 'Uploading…') : t('common.upload')}
          </button>
        </div>
        {/* Drag-and-drop zone */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={onDrop}
          onClick={() => fileRef.current?.click()}
          className="cursor-pointer rounded-xl border-2 border-dashed border-ink-200 px-4 py-5 text-center text-sm text-ink-400 transition-colors hover:border-brand-400 hover:bg-brand-50/30"
        >
          <Upload size={20} className="mx-auto mb-1 text-ink-300" />
          {lang === 'ar' ? 'اسحب الصور هنا أو اضغط للاختيار' : 'Drag images here or click to choose'}
        </div>
        <AnimatePresence>
          {busy && progress.total > 0 && (
            <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
              <div className="flex items-center justify-between pb-1 text-xs font-semibold text-ink-500">
                <span>{lang === 'ar' ? 'جاري رفع الصور…' : 'Uploading images…'}</span>
                <span>{Math.round((progress.done / progress.total) * 100)}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-ink-100">
                <motion.div className="h-full rounded-full bg-brand-500"
                  animate={{ width: `${(progress.done / progress.total) * 100}%` }}
                  transition={{ ease: 'easeOut', duration: 0.4 }} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {uploadError && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-600">{uploadError}</p>}
      </div>

      {photos.length === 0 ? (
        <div className="card"><EmptyState icon={<Images size={28} />} title={lang === 'ar' ? 'لا صور بعد' : 'No images yet'} hint={lang === 'ar' ? 'ارفع صور قبل/بعد أو أشعة' : 'Upload before/after photos or X-rays'} /></div>
      ) : (
        groups.map((g) => (
          <div key={g.c} className="card p-4">
            <div className="mb-3 flex items-center gap-2">
              {g.c === 'xray' ? <Scan size={16} className="text-brand-500" /> : <Images size={16} className="text-brand-500" />}
              <h3 className="font-bold text-ink-800">{L(CATEGORIES[g.c])}</h3>
              <span className="chip bg-ink-100 text-ink-500">{g.items.length}</span>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {g.items.map((p) => (
                <div key={p.id} className="group relative aspect-square overflow-hidden rounded-xl border border-ink-100 bg-ink-50">
                  {urls[p.id] ? (
                    <img src={urls[p.id]} alt="" onClick={() => p.dicom?.version===2 ? setStudyOpen(p) : setLightbox(urls[p.id])} className={cx('h-full w-full cursor-zoom-in object-cover', g.c === 'xray' && 'bg-black')} />
                  ) : loadState[p.id] === 'loading' || !loadState[p.id] ? (
                    <span className="shimmer block h-full w-full" />
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center gap-2 p-3 text-center text-ink-400">
                      <ImageOff size={24} />
                      <span className="text-[11px] font-semibold leading-relaxed">
                        {lang === 'ar'
                          ? (loadState[p.id] === 'missing'
                              ? 'الصورة القديمة لم تُرفع للسحابة بعد. افتحها مرة من الجهاز الذي أُضيفت منه.'
                              : 'تعذر تحميل الصورة. تحقق من الإنترنت ثم أعد المحاولة.')
                          : (loadState[p.id] === 'missing'
                              ? 'This older image is not in the cloud yet. Open it once on the device where it was added.'
                              : 'Could not load the image. Check your connection, then retry.')}
                      </span>
                      <button type="button" onClick={() => retryLoad(p.id)} className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-600">
                        <RefreshCw size={12} /> {lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}
                      </button>
                    </div>
                  )}
                  <button disabled={!canReceive} onClick={() => remove(p)} className="absolute top-2 rounded-lg bg-white/90 p-1.5 text-rose-500 opacity-100 shadow transition-opacity sm:opacity-0 sm:group-hover:opacity-100 end-2"><Trash2 size={14} /></button>
                  <span className="absolute bottom-1 rounded bg-black/50 px-1.5 py-0.5 text-[10px] text-white start-1">{fmtDate(p.date, lang)}</span>
                  {p.dicom?.version===2&&<button type="button" onClick={()=>setStudyOpen(p)} className="absolute bottom-1 end-1 rounded bg-brand-700 px-2 py-1 text-[10px] text-white">{p.dicom.frameCount} {lang==='ar'?'شريحة':'frames'}</button>}
                </div>
              ))}
            </div>
          </div>
        ))
      )}

      {receiverOpen && canReceive && <XrayReceiver key={`${clinic?.id}:${currentUser?.id}:${patient.id}`} patient={patient} onClose={() => setReceiverOpen(false)}/>}
      {studyOpen&&<DicomStudyViewer key={`${clinic?.id}:${currentUser?.id}:${patient.id}:${studyOpen.id}`} photo={studyOpen} clinicId={clinic?.id} patientId={patient.id} onClose={()=>setStudyOpen(null)}/>}
      {lightbox && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6" onClick={() => setLightbox(null)}>
          <button className="absolute top-4 rounded-lg bg-white/10 p-2 text-white end-4"><X size={22} /></button>
          <img src={lightbox} alt="" className="max-h-full max-w-full rounded-lg object-contain" />
        </div>
      )}
    </div>
  )
}
