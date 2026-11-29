import { useEffect, useRef } from 'react'
import { X, ArrowLeft, ArrowRight, ScanLine, Layers, Percent, FolderOpen, Sparkles, Check } from 'lucide-react'
import './ReleaseNotice.css'
export default function ReleaseNoticeDialog({ open, onClose, onExplore, lang = 'ar' }) {
  const dialog = useRef(null), ar = lang === 'ar', L = (a,b) => ar ? a : b
  useEffect(() => {
    const node = dialog.current
    if (!open) { if (node.open) node.close(); return }
    const previousFocus = document.activeElement
    node.showModal()
    return () => { node.close(); previousFocus?.focus?.() }
  }, [open])
  const features = [
    [Layers, L('أكثر من علاج للسن نفسه','Multiple treatments per tooth'), L('عصب وتلبيسة، أو حشوة وتبييض: كل علاج بسعره وحالته، مع عدد العلاجات على مخطط الأسنان.','Root canal and crown, or filling and whitening: separate prices and statuses, with treatment counts on the chart.')],
    [Percent, L('خصم الإدارة','Administration discount'), L('اعتمد مبلغًا أو نسبة على العلاجات الحالية، وشاهد الصافي في حساب المريض والتقارير.','Approve an amount or percentage on current treatments and see net fees in patient balances and reports.')],
    [FolderOpen, L('الأصل محفوظ معك','Keep the original'), L('راجع شرائح الفحص من ملف المريض على الموقع والتطبيق، ونزّل ملفات DICOM الأصلية عند الحاجة.','Review study frames in the patient file on web and desktop, and download original DICOM files when needed.')],
  ]
  return (
    <dialog ref={dialog} className="release-dialog" dir={ar?'rtl':'ltr'} aria-labelledby="release-title" onCancel={()=>onClose()} onClick={e=>{if(e.target===dialog.current)onClose()}}>
      <div className="release-content">
        <header className="release-head">
          <div className="release-eyebrow"><span className="release-brand">DentalCloud</span><span className="release-pill"><Sparkles size={12}/>{L('جديد لعيادتك','NEW FOR YOUR CLINIC')}</span></div>
          <button className="release-close" aria-label={L('إغلاق','Close')} onClick={()=>onClose()}><X size={19}/></button>
          <h1 id="release-title">{L('تفاصيل العلاج، أوضح وأقرب.','Your treatment details, brought together.')}</h1>
          <p>{L('تحديثات جديدة لمخطط الأسنان، الحسابات والأشعة.','New tools for your dental chart, patient billing and imaging.')}</p>
        </header>
        <section className="release-featured">
          <div className="release-featured-copy"><span className="release-feature-label"><ScanLine size={15}/>{L('استقبال الأشعة','IMAGING IMPORT')}</span><h2>{L('من برنامج الأشعة إلى ملف المريض.','From imaging software to the patient file.')}</h2><p>{L('في أحدث تطبيق للكمبيوتر: استقبل صور مجلد التصدير أو اربط إرسال DICOM بعد الإعداد الأولي، ثم راجع الفحص واحفظه للمريض.','In the latest desktop app: receive images from an export folder or configure a DICOM sender, then review and save the study to the patient.')}</p><span className="release-location">{L('ملف المريض ← الصور والأشعة','Patient file → Photos & X-rays')}</span></div>
          <div className="release-art" aria-hidden="true"><div className="release-paper back"/><div className="release-paper"><ScanLine size={25}/><i/><i/><i/><span className="release-check"><Check size={18}/></span></div><span className="release-art-dot"/></div>
        </section>
        <div className="release-features">{features.map(([Icon,title,description],i)=><section className="release-item" key={i}><span className={`release-icon icon-${i}`}><Icon size={20} strokeWidth={1.7}/></span><div><h2>{title}</h2><p>{description}</p></div></section>)}</div>
        <footer className="release-footer"><span>{L('كل شيء بمكانه المعتاد.','Everything is right where you left it.')}</span><button autoFocus className="release-start" onClick={()=>onExplore ? onExplore() : onClose()}>{L('اكتشف التحديث','Explore the update')}{ar?<ArrowLeft size={17}/>:<ArrowRight size={17}/>}</button></footer>
      </div>
    </dialog>
  )
}
