import { useEffect, useRef } from 'react'
import { X, ArrowLeft, ArrowRight, CirclePlay, MousePointer2, VolumeX, PanelsTopLeft, Sparkles } from 'lucide-react'
import './ReleaseNotice.css'
export default function ReleaseNoticeDialog({ open, onClose, lang = 'ar' }) {
  const dialog = useRef(null), ar = lang === 'ar', L = (a,b) => ar ? a : b
  useEffect(() => {
    const node = dialog.current
    if (!open) { if (node.open) node.close(); return }
    const previousFocus = document.activeElement
    node.showModal()
    return () => { node.close(); previousFocus?.focus?.() }
  }, [open])
  const features = [
    [MousePointer2, L('جنب الميزة التي تستخدمها','Right beside the feature'), L('زر «شرح» صغير يفتح الخطوات الخاصة بالمهمة التي تعمل عليها.','A small Guide button opens the steps for your current task.')],
    [VolumeX, L('بهدوء، وعلى راحتك','Quietly, at your pace'), L('شرح مكتوب دون صوت. يبدأ فقط عندما تضغط التشغيل، ويمكنك إيقافه وإعادته.','Silent Arabic instructions. Playback starts only when you press play; pause or replay whenever you need.')],
    [PanelsTopLeft, L('ارجع لشغلك مباشرة','Return straight to your work'), L('يفتح الشرح داخل التطبيق. أغلقه لتكمل من نفس المكان وبياناتك محفوظة في النموذج.','The guide opens inside the app. Close it to continue in the same place with your form entries intact.')],
  ]
  return (
    <dialog ref={dialog} className="release-dialog" dir={ar?'rtl':'ltr'} aria-labelledby="release-title" onCancel={()=>onClose()} onClick={e=>{if(e.target===dialog.current)onClose()}}>
      <div className="release-content">
        <header className="release-head">
          <div className="release-eyebrow"><span className="release-brand">DentalCloud</span><span className="release-pill"><Sparkles size={12}/>{L('جديد لعيادتك','NEW FOR YOUR CLINIC')}</span></div>
          <button className="release-close" aria-label={L('إغلاق','Close')} onClick={()=>onClose()}><X size={19}/></button>
          <h1 id="release-title">{L('شرح صغير، وقت ما تحتاجه.','A little guidance, when you need it.')}</h1>
          <p>{L('شروحات قصيرة صارت أقرب لشغلك اليومي.','Short guides are now part of your everyday workspace.')}</p>
        </header>
        <section className="release-featured">
          <div className="release-featured-copy"><span className="release-feature-label"><CirclePlay size={15}/>{L('جديد: شروحات الميزات','NEW: FEATURE GUIDES')}</span><h2>{L('خطوات واضحة، في نصف دقيقة تقريبًا.','Clear steps in about half a minute.')}</h2><p>{L('45 شرحًا للمرضى والمواعيد والعلاجات والمدفوعات وبقية أدوات العيادة، تفتح منها ما تحتاجه فقط.','45 guides cover patients, appointments, treatments, payments and clinic tools. Open just the one you need.')}</p><span className="release-location">{L('ابحث عن زر «شرح» بجانب عنوان الميزة أو داخل نموذجها.','Look for Guide beside a feature heading or inside its form.')}</span></div>
          <div className="release-guide-art" aria-hidden="true"><span><CirclePlay size={16}/>{L('شرح','Guide')}</span><div><CirclePlay size={34} strokeWidth={1.3}/><i/><small>0:00 / 0:30</small></div></div>
        </section>
        <div className="release-features">{features.map(([Icon,title,description],i)=><section className="release-item" key={i}><span className={`release-icon icon-${i}`}><Icon size={20} strokeWidth={1.7}/></span><div><h2>{title}</h2><p>{description}</p></div></section>)}</div>
        <footer className="release-footer"><span>{L('كل شيء بمكانه المعتاد.','Everything is right where you left it.')}</span><button autoFocus className="release-start" onClick={()=>onClose()}>{L('يلا نبدأ','Let’s get started')}{ar?<ArrowLeft size={17}/>:<ArrowRight size={17}/>}</button></footer>
      </div>
    </dialog>
  )
}
