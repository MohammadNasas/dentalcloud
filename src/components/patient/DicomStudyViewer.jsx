import { useEffect, useRef, useState } from 'react'
import { Download, RefreshCw, ChevronLeft, ChevronRight } from 'lucide-react'
import { Modal } from '../ui'
import { useI18n } from '../../i18n/I18nContext'
import { loadDicomManifest, verifiedDicomAsset, downloadDicomInstance } from '../../lib/dicomMedia'
import { saveAs } from 'file-saver'
import { writeStudyZip } from '../../lib/studyZip'

export default function DicomStudyViewer({photo,clinicId,patientId,onClose}) {
  const {lang}=useI18n(), text=(a,b)=>lang==='ar'?a:b
  const [data,setData]=useState(null), [index,setIndex]=useState(0), [url,setUrl]=useState(null)
  const [error,setError]=useState(''), [busy,setBusy]=useState(false), [zoom,setZoom]=useState(1)
  const [exportProgress,setExportProgress]=useState(null)
  const alive=useRef(true)
  useEffect(()=>{
    alive.current=true
    loadDicomManifest(photo,{clinicId,patientId}).then(result=>{if(alive.current)setData(result)}).catch(()=>{if(alive.current)setError('load')})
    return()=>{alive.current=false}
  },[photo.id,photo.dicom.snapshot,clinicId,patientId])
  const frames=data?.manifest.instances.flatMap((instance,i)=>instance.previews.map((asset,frame)=>({instance,i,frame,asset})))||[]
  const current=frames[index]
  useEffect(()=>{
    let active=true,objectUrl
    setUrl(null);setZoom(1)
    if(current)verifiedDicomAsset(current.asset,data.prefix).then(blob=>{if(active){objectUrl=URL.createObjectURL(blob);setUrl(objectUrl)}}).catch(()=>{if(active)setError('load')})
    return()=>{active=false;if(objectUrl)URL.revokeObjectURL(objectUrl)}
  },[data,index])
  async function download(){
    if(busy||!current)return
    setBusy(true);setError('')
    try{const blob=await downloadDicomInstance(current.instance,data.prefix);if(alive.current)saveAs(blob,`DICOM-${current.i+1}.dcm`)}
    catch{if(alive.current)setError('download')}
    finally{if(alive.current)setBusy(false)}
  }
  async function exportStudy(){
    if(busy||!data)return
    setBusy(true);setError('');setExportProgress(0)
    let sink
    const checked=value=>{if(value?.error)throw Error(value.error);return value}
    try{
      if(window.dentalXray?.openDicomExport){
        const result=checked(await window.dentalXray.openDicomExport());if(result.canceled)return
        let sequence=0
        sink={write:async bytes=>checked(await window.dentalXray.appendDicomExport(result.token,sequence++,bytes)),close:async()=>checked(await window.dentalXray.finishDicomExport(result.token)),abort:()=>window.dentalXray.abortDicomExport(result.token)}
      }else if(window.showSaveFilePicker){
        const handle=await window.showSaveFilePicker({suggestedName:'DentalCloud-DICOM.zip',types:[{description:'ZIP archive',accept:{'application/zip':['.zip']}}]})
        sink=await handle.createWritable()
      }else{
        if(data.manifest.instances.reduce((n,i)=>n+i.size,0)>128*1024*1024)throw Error('use_desktop_export')
        const chunks=[]
        sink={write:async bytes=>{chunks.push(bytes)},close:async()=>saveAs(new Blob(chunks,{type:'application/zip'}),'DentalCloud-DICOM.zip'),abort:async()=>{chunks.length=0}}
      }
      const files=async function*(){
        let index=0
        for(const instance of data.manifest.instances){
          yield {name:`DICOM-${++index}.dcm`,size:instance.size,chunks:(async function*(){for(const part of instance.parts){const blob=await verifiedDicomAsset(part,data.prefix);yield new Uint8Array(await blob.arrayBuffer())}})()}
        }
      }
      await writeStudyZip(files(),sink,()=>alive.current,done=>{if(alive.current)setExportProgress(done)})
    }catch(e){await sink?.abort().catch(()=>{});if(alive.current&&e.name!=='AbortError')setError(e.message)}
    finally{if(alive.current){setBusy(false);setExportProgress(null)}}
  }
  return <Modal open title={text('فحص الأشعة','Imaging study')} size="lg" onClose={onClose}>
    <div className="space-y-3">
      <p className="text-xs text-ink-500">{photo.dicom.instanceCount} {text('ملف DICOM','DICOM files')} · {photo.dicom.frameCount} {text('صورة / شريحة','images / frames')}</p>
      <button type="button" className="btn-outline text-xs" disabled={busy||!data} onClick={exportStudy}><Download size={15}/>{exportProgress!==null?`${exportProgress} / ${photo.dicom.instanceCount}`:text('تحميل الفحص كاملًا ZIP','Download complete study ZIP')}</button>
      <div className="h-[min(45vh,380px)] bg-ink-900 rounded-xl overflow-auto flex items-center justify-center">{url?<img src={url} className="max-w-full max-h-full object-contain" style={{transform:`scale(${zoom})`}} alt={text(`الشريحة ${index+1}`,`Frame ${index+1}`)}/>:<RefreshCw className="animate-spin text-white/60"/>}</div>
      {!!frames.length&&<>
        <div className="flex items-center gap-3" dir="ltr"><button className="btn-outline p-2" disabled={index===0} onClick={()=>setIndex(i=>i-1)} aria-label={text('الشريحة السابقة','Previous frame')}><ChevronLeft size={17}/></button><input type="range" min="0" max={frames.length-1} value={index} onChange={e=>setIndex(Number(e.target.value))} className="flex-1 accent-teal-600" aria-label={text('الشريحة','Frame')}/><span className="text-xs">{index+1} / {frames.length}</span><button className="btn-outline p-2" disabled={index===frames.length-1} onClick={()=>setIndex(i=>i+1)} aria-label={text('الشريحة التالية','Next frame')}><ChevronRight size={17}/></button></div>
        <div className="flex flex-wrap items-center justify-between gap-3"><label className="text-xs flex items-center gap-2">{text('تكبير','Zoom')}<input type="range" min="1" max="3" step="0.1" value={zoom} onChange={e=>setZoom(Number(e.target.value))}/></label><button className="btn-outline text-xs" disabled={busy} onClick={download}>{busy?<RefreshCw size={15} className="animate-spin"/>:<Download size={15}/>} {text('تحميل ملف DICOM الأصلي لهذه الشريحة','Download this frame’s original DICOM file')}</button></div>
      </>}
      {error&&<p role="alert" className="text-xs text-rose-600">{error==='use_desktop_export'?text('لتحميل هذا الفحص الكبير، استخدم تطبيق الكمبيوتر أو متصفحًا يدعم الحفظ المباشر مثل Chrome.','For this large study, use the desktop app or a browser with direct file saving such as Chrome.'):text('تعذر تحميل الملف أو التحقق من سلامته. أغلق الفحص وأعد فتحه بعد التحقق من الاتصال.','Could not load or verify the file. Check your connection, then reopen this study.')}</p>}
      <p className="text-[11px] leading-5 text-ink-400">{text('هذه معاينات للصور المستلمة، وليست عارض تشخيص ثلاثي الأبعاد. للتشخيص والقياس افتح ملفات DICOM الأصلية ببرنامج الأشعة.','These are previews of received frames, not a diagnostic 3D viewer. Open original DICOM files in imaging software for diagnosis and measurements.')}</p>
    </div>
  </Modal>
}
