import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { CirclePlay, X, RotateCcw, Play, Pause, Maximize, Minimize } from 'lucide-react'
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
  const frame = useRef(null)
  const expandedRef = useRef(false)
  const [failed, setFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  expandedRef.current = expanded
  const full = fullscreen || expanded

  async function togglePlayback() {
    const player = video.current
    if (!player) return
    if (!player.paused) { player.pause(); return }
    if (player.ended) player.currentTime = 0
    setFailed(false)
    try { await player.play() }
    catch (error) {
      if (player.isConnected && error.name !== 'AbortError') setFailed(true)
    }
  }

  async function toggleFullscreen() {
    if (expanded) { setExpanded(false); return }
    const current = document.fullscreenElement || document.webkitFullscreenElement
    try {
      if (current === frame.current) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen
        await exit?.call(document)
      } else {
        const request = frame.current?.requestFullscreen || frame.current?.webkitRequestFullscreen
        if (request) await request.call(frame.current)
        else setExpanded(true)
      }
    } catch {
      // Embedded/mobile browsers may disallow native fullscreen. Expand the
      // same player inside the dialog so the simple controls remain available.
      setExpanded(true)
    }
  }

  useEffect(() => {
    const onFullscreen = () => setFullscreen((document.fullscreenElement || document.webkitFullscreenElement) === frame.current)
    document.addEventListener('fullscreenchange', onFullscreen)
    document.addEventListener('webkitfullscreenchange', onFullscreen)
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreen)
      document.removeEventListener('webkitfullscreenchange', onFullscreen)
    }
  }, [])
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
      if (event.key !== 'Escape' || document.fullscreenElement || document.webkitFullscreenElement) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (expandedRef.current) { setExpanded(false); return }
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
  return createPortal(<dialog ref={dialog} className={`tutorial-dialog${expanded ? ' tutorial-dialog--expanded' : ''}`} dir={ar ? 'rtl' : 'ltr'}
    aria-labelledby="tutorial-title" aria-describedby="tutorial-description"
    onCancel={(event) => { event.preventDefault(); if (expanded) setExpanded(false); else onClose() }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="tutorial-dialog__content">
      <header className="tutorial-dialog__header">
        <div><h2 id="tutorial-title">{lesson.title}</h2>
          <p id="tutorial-description">{lesson.seconds} {ar ? 'ثانية · شرح مكتوب دون صوت' : 'sec · Silent guide in Arabic'}</p></div>
        <button type="button" autoFocus className="tutorial-dialog__close" aria-label={ar ? 'إغلاق الشرح' : 'Close guide'} onClick={onClose}><X size={21} /></button>
      </header>
      <div ref={frame} className="tutorial-player">
        <video ref={video} controls={false} playsInline preload="none" autoPlay={false}
          disablePictureInPicture disableRemotePlayback controlsList="nodownload noremoteplayback noplaybackrate"
          poster={tutorialAsset(lesson.poster)} src={tutorialAsset(lesson.video)}
          aria-label={lesson.title} onClick={togglePlayback} onContextMenu={event => event.preventDefault()}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
          onError={() => { setPlaying(false); setFailed(true) }} />
        <div className="tutorial-player__controls">
          <button type="button" onClick={togglePlayback} aria-label={playing ? (ar ? 'إيقاف مؤقت' : 'Pause') : (ar ? 'تشغيل الفيديو' : 'Play video')}>
            {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
            <span>{playing ? (ar ? 'إيقاف مؤقت' : 'Pause') : (ar ? 'تشغيل' : 'Play')}</span>
          </button>
          <button type="button" onClick={toggleFullscreen} aria-pressed={full} aria-label={full ? (ar ? 'الخروج من ملء الشاشة' : 'Exit fullscreen') : (ar ? 'ملء الشاشة' : 'Fullscreen')}>
            {full ? <Minimize size={18} aria-hidden="true" /> : <Maximize size={18} aria-hidden="true" />}
            <span>{full ? (ar ? 'تصغير' : 'Exit fullscreen') : (ar ? 'ملء الشاشة' : 'Fullscreen')}</span>
          </button>
        </div>
      </div>
      <footer className="tutorial-dialog__footer">
        {failed ? <div className="tutorial-dialog__error" role="alert"><span>{ar ? 'تعذّر تحميل الفيديو. حاول مرة أخرى.' : 'The video could not load. Please try again.'}</span>
          <button type="button" onClick={() => { setFailed(false); video.current?.load() }}><RotateCcw size={15} />{ar ? 'إعادة المحاولة' : 'Retry'}</button></div>
          : <p>{ar ? 'اضغط التشغيل عندما تكون جاهزًا. يمكنك الإيقاف والإعادة بأي وقت.' : 'Press play when you are ready. Pause or replay at any time.'}</p>}
      </footer>
    </div>
  </dialog>, document.body)
}
