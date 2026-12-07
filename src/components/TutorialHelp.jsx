import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { CirclePlay, X, RotateCcw } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import { tutorials, tutorialAsset } from '../lib/tutorials'
import './TutorialHelp.css'

const TutorialContext = createContext(null)

export function TutorialProvider({ children }) {
  const [active, setActive] = useState(null)
  const location = useLocation()
  const close = useCallback(() => setActive(null), [])
  const open = useCallback((id, trigger) => {
    if (tutorials[id]) setActive({ id, trigger })
  }, [])
  useEffect(close, [location.pathname, location.search, close])
  return <TutorialContext.Provider value={open}>
    {children}
    {active && <TutorialDialog key={active.id} lesson={tutorials[active.id]} trigger={active.trigger} onClose={close} />}
  </TutorialContext.Provider>
}

export function HelpButton({ id, label, light = false, className = '' }) {
  const open = useContext(TutorialContext)
  const { lang } = useI18n()
  const lesson = tutorials[id]
  if (!open || !lesson) return null
  const text = label || (lang === 'ar' ? 'شرح' : 'Guide')
  return <button type="button" className={`tutorial-help ${light ? 'tutorial-help--light' : ''} ${className}`}
    data-tutorial={id} aria-haspopup="dialog" aria-label={`${text}: ${lesson.title}`}
    title={`${lesson.title} · ${lesson.seconds} ${lang === 'ar' ? 'ثانية' : 'sec'}`}
    onClick={(event) => { event.stopPropagation(); open(id, event.currentTarget) }}>
    <CirclePlay size={15} aria-hidden="true" /><span>{text}</span>
  </button>
}

function TutorialDialog({ lesson, trigger, onClose }) {
  const { lang } = useI18n()
  const ar = lang === 'ar'
  const dialog = useRef(null)
  const video = useRef(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const element = dialog.current, player = video.current
    const previousOverflow = document.body.style.overflow
    // Restore the source when React replays effects in development StrictMode.
    if (player) player.src = tutorialAsset(lesson.video)
    element.showModal()
    document.body.style.overflow = 'hidden'
    // A guide can sit above an edit form. Escape must close only the guide.
    const onKey = (event) => {
      // Keep underlying form focus traps from intercepting the native dialog's Tab.
      if (event.key === 'Tab') { event.stopImmediatePropagation(); return }
      if (event.key !== 'Escape' || document.fullscreenElement) return
      event.preventDefault()
      event.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      player?.pause()
      player?.removeAttribute('src')
      player?.load()
      element.close()
      document.body.style.overflow = previousOverflow
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [onClose, trigger, lesson.video])
  return createPortal(<dialog ref={dialog} className="tutorial-dialog" dir={ar ? 'rtl' : 'ltr'}
    aria-labelledby="tutorial-title" aria-describedby="tutorial-description"
    onCancel={(event) => { event.preventDefault(); onClose() }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="tutorial-dialog__content">
      <header className="tutorial-dialog__header">
        <div><h2 id="tutorial-title">{lesson.title}</h2>
          <p id="tutorial-description">{lesson.seconds} {ar ? 'ثانية · شرح مكتوب دون صوت' : 'sec · Silent guide in Arabic'}</p></div>
        <button type="button" autoFocus className="tutorial-dialog__close" aria-label={ar ? 'إغلاق الشرح' : 'Close guide'} onClick={onClose}><X size={21} /></button>
      </header>
      <video ref={video} controls playsInline preload="none" autoPlay={false}
        poster={tutorialAsset(lesson.poster)} src={tutorialAsset(lesson.video)}
        aria-label={lesson.title} onError={() => setFailed(true)} />
      <footer className="tutorial-dialog__footer">
        {failed ? <div className="tutorial-dialog__error" role="alert"><span>{ar ? 'تعذّر تحميل الفيديو. حاول مرة أخرى.' : 'The video could not load. Please try again.'}</span>
          <button type="button" onClick={() => { setFailed(false); video.current?.load() }}><RotateCcw size={15} />{ar ? 'إعادة المحاولة' : 'Retry'}</button></div>
          : <p>{ar ? 'اضغط التشغيل عندما تكون جاهزًا. يمكنك الإيقاف والإعادة بأي وقت.' : 'Press play when you are ready. Pause or replay at any time.'}</p>}
      </footer>
    </div>
  </dialog>, document.body)
}
