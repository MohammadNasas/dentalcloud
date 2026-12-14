import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, ArrowLeft, ArrowUpLeft, Building2, Check, CircleDollarSign, Clock3, CreditCard, History, LockKeyhole, LogOut, RefreshCw, Search, ShieldCheck, Users, X } from 'lucide-react'
import { supabase } from '../lib/supabaseClient.js'

const TZ = 'Asia/Hebron'
const stamp = (x, time=true) => x ? new Date(x).toLocaleString('ar-EG-u-nu-latn', {
  timeZone: TZ, day:'numeric', month:'short', year:'numeric', ...(time ? {hour:'2-digit',minute:'2-digit'} : {}),
}) : '—'
const day = value => new Date(value).toLocaleDateString('sv-SE',{timeZone:TZ})
const money = value => '$' + value.toLocaleString('en-US')
const states = {paid:'مدفوعة',trial:'تجربة',other:'وصول آخر',new:'لم تُفعّل',student:'طالب',expired:'منتهية'}
const actions = {grant:'منح شهر مجاني',extend:'تمديد شهر',stop:'إيقاف التجربة'}
const errors = {
  owner:'سجّل الدخول أولًا بحساب مالك DentalCloud في هذا المتصفح، ثم ارجع للوحة.',
  denied:'تعذّر التحقق من بيانات الدخول.', locked:'تم تعليق الدخول مؤقتًا. أعد المحاولة بعد 15 دقيقة.',
  expired:'انتهت الجلسة. سجّل الدخول من جديد.', changed:'تغيّرت بيانات العيادة. حدّث القائمة قبل أي تعديل.',
  protected:'الإجراء غير متاح لهذه العيادة. حدّث البيانات وراجع حالة الاشتراك.',
  invalid:'راجع الحقول المطلوبة.', unavailable:'تعذّر الاتصال بالخدمة. حدّث الصفحة للتحقق قبل إعادة المحاولة.',
}
const issues = {
  request_failed:'تعذّر إرسال طلب الاشتراك',server_error:'خطأ في معالجة الطلب',subscription_failed:'تعذّر إنشاء الاشتراك',
  checkout_resume_failed:'تعذّر استعادة طلب سابق',checkout_resume_unavailable:'لا يمكن متابعة الطلب السابق',
  auth_failed:'تعذّر اتصال الدفع مع PayPal',subscription_not_active:'لم يتفعّل الاشتراك بعد',
  subscription_lookup_failed:'تعذّر التحقق من الاشتراك',trial_already_used:'سبق استخدام التجربة',
  pending_other_plan:'طلب معلّق لخطة أخرى',subscription_clinic_mismatch:'اختلاف العيادة المرتبطة',
  bad_subscription_reference:'مرجع الاشتراك غير صالح',trial_not_reserved:'لم يُحجز شهر التجربة',amount_mismatch:'المبلغ غير مطابق',
}
async function getOwnerSession() {
  // A stalled session refresh in another tab must not disable this form indefinitely.
  let timeout
  try {
    const result=await Promise.race([
      supabase?.auth.getSession(),
      new Promise((_,reject)=>{ timeout=setTimeout(()=>reject(new Error('unavailable')),12000) }),
    ])
    return result?.data?.session
  } finally { clearTimeout(timeout) }
}
async function call(action, args={}) {
  const session = await getOwnerSession()
  if (!session?.access_token) throw new Error('owner')
  const res = await fetch(location.pathname,{
    method:'POST', mode:'cors', credentials:'same-origin', cache:'no-store', redirect:'error',
    headers:{'Content-Type':'application/json', Authorization:'Bearer '+session.access_token},
    body:JSON.stringify({action,...args}), signal:AbortSignal.timeout(25000),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'unavailable')
  return data
}
function Brand() {
  return <div className="brand" dir="ltr"><img src="/logo.png" alt=""/>Dental<span>Cloud</span></div>
}
function Login({busy,error,execute}) {
  function submit(e) {
    e.preventDefault()
    const form = e.currentTarget
    const details = Object.fromEntries(new FormData(form))
    form.elements.password.value=''
    execute('login',details)
  }
  return <main className="gate">
    <section className="login">
      <Brand/>
      <div className="seal"><LockKeyhole size={24}/></div>
      <h1>لوحة المالك</h1>
      <p>تأكّد إنك داخل بحساب مالك المنصّة على هذا المتصفح، ثم أدخل بيانات الإدارة.</p>
      <form onSubmit={submit}>
        <label>اسم المستخدم<input dir="ltr" name="username" autoComplete="username" maxLength={100} required/></label>
        <label>كلمة المرور<input dir="ltr" type="password" name="password" autoComplete="current-password" maxLength={256} required/></label>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy?'جارٍ التحقق…':'دخول آمن'}<ArrowLeft size={17}/></button>
      </form>
      <a href="/login" target="_blank" rel="noreferrer noopener">تسجيل الدخول إلى DentalCloud <ArrowUpLeft size={14}/></a>
    </section>
  </main>
}
function Trend({days}) {
  const high = Math.max(...days.map(d=>d.total),1)
  return <section className="panel trend">
    <div className="line"><h2>نشاط العيادات</h2><small>آخر 14 يومًا</small></div>
    <div className="bars" dir="ltr">{days.map(d=><div className="bar" key={d.date} title={d.date}>
      <b>{d.total}</b>
      <svg viewBox="0 0 30 80" preserveAspectRatio="none" aria-hidden="true">
        <rect x="1" y={80-76*d.total/high} width="28" height={76*d.total/high} rx="4" />
      </svg>
      <small>{d.date.slice(8)}/{d.date.slice(5,7)}</small>
    </div>)}</div>
  </section>
}
function Status({row}) {
  return <div className="pills"><span className={'tag '+row.state}>{states[row.state]}</span>
    {row.pending && <span className="tag pending">طلب معلّق</span>}
    {row.failed && <span className="tag expired">تعثّر دفع</span>}</div>
}
function Identity({row}) {
  return <div className="identity"><strong dir="auto">{row.name||'عيادة بدون اسم'}</strong><bdi dir="ltr">{row.email||'—'}</bdi></div>
}
function ClinicDialog({row,close,busy,execute,error}) {
  const ref = useRef()
  const [action,select]=useState('')
  const [reason,setReason]=useState('')
  useEffect(()=>{ const dlg=ref.current; dlg.showModal(); return ()=>dlg.close() },[])
  return <dialog ref={ref} onCancel={e=>{e.preventDefault();if(!busy)close()}} aria-label="إدارة اشتراك العيادة">
    <div className="line"><h2>تفاصيل الاشتراك</h2><button aria-label="إغلاق" disabled={busy} onClick={close}><X size={19}/></button></div>
    <div className="subject"><Identity row={row}/><Status row={row}/></div>
    <dl>
      <dt>التسجيل</dt><dd>{stamp(row.created)}</dd>
      <dt>آخر نشاط</dt><dd>{stamp(row.seen)}</dd>
      <dt>انتهاء الوصول</dt><dd>{stamp(row.ends)}</dd>
      <dt>آخر دفعة موثّقة</dt><dd>{row.verified ? (row.monthly?'شهري · ':'سنوي · ')+stamp(row.paidAt,false):'—'}</dd>
    </dl>
    {!row.actions.length ? <p className="notice">الإدارة اليدوية غير متاحة لهذا الحساب. الاشتراكات المدفوعة وطلبات PayPal والحسابات المحمية تُراجع من مصدرها.</p> :
      !action ? <div className="line">{row.actions.map(a=><button key={a} className={a==='stop'?'danger':'primary'} onClick={()=>select(a)}>{actions[a]}</button>)}</div> :
        <form onSubmit={e=>{e.preventDefault();execute(action,{id:row.id,revision:row.revision,reason:reason.trim()})}}>
          <p className="notice">{action==='stop'?'سينتهي الوصول المجاني فورًا وسيُطلب الدفع، دون حذف الملفات.':
            action==='grant'?'ستبدأ تجربة Pro لشهر تقويمي من الآن، ويُطلب الدفع عند انتهائها.':'سيُضاف شهر تقويمي إلى تاريخ الانتهاء الحالي.'} لا يُجرى أي خصم مالي.</p>
          <label>سبب التعديل<input required minLength={3} maxLength={180} value={reason} onChange={e=>setReason(e.target.value)} placeholder="دون معلومات مرضى"/></label>
          <div className="line"><button className={action==='stop'?'danger':'primary'} disabled={busy||reason.trim().length<3}>تأكيد {actions[action]}</button>
            <button type="button" disabled={busy} onClick={()=>select('')}>رجوع</button></div>
        </form>}
    {error && <p role="alert">{error}</p>}
  </dialog>
}
function Log({items,rows,isIssue}) {
  return <section className="panel logs">
    <h2>{isIssue?'تعثّر طلبات الدفع':'سجل إدارة التجارب'}</h2>
    <p>{isIssue?'آخر 100 مشكلة مسجّلة منذ تفعيل الرصد. تُدمج المحاولات المتطابقة خلال دقيقة. بعض الطلبات قد تكتمل لاحقًا.':'آخر 100 تعديل من اللوحة بتوقيت فلسطين.'}</p>
    {!items.length && <p className="empty">لا توجد سجلات بعد.</p>}
    {items.map(item=><article key={item.id}>
      <Identity row={rows.find(c=>c.id===item.clinic_id)||{name:'عيادة غير متاحة'}}/>
      <div><strong>{isIssue?(item.stage==='create'?'إنشاء الطلب':'تأكيد الدفع'):actions[item.action]}</strong>
        <p>{isIssue?issues[item.code]||'تعذّر إتمام الطلب':item.reason}</p>
        {!isIssue && <small>الانتهاء السابق {stamp(item.previous_end)} · الجديد {stamp(item.new_end)}</small>}</div>
      <time>{stamp(item.at_time)}</time>
    </article>)}
  </section>
}
function Dashboard({data,execute,busy,error,message,clear}) {
  const [tab,setTab]=useState('clinics')
  const [status,filter]=useState('all')
  const [q,search]=useState('')
  const [selected,select]=useState(null)
  const [limit,show]=useState(20)
  const rows=data.clinics, now=Date.parse(data.now)
  const today=r=>r.seen && day(r.seen)===day(data.now)
  const idle=r=>Date.parse(r.seen||r.created)<now-7*86400000
  const soon=r=>Date.parse(r.ends)>now && Date.parse(r.ends)<=now+7*86400000
  const filters={today,idle,soon,pending:r=>r.pending,failed:r=>r.failed,all:()=>true}
  const matches=(r,k)=>filters[k]?filters[k](r):r.state===k
  const count=k=>rows.filter(r=>matches(r,k)).length
  const visible=rows.filter(r=>matches(r,status)&&[r.name,r.email].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
  const verified=rows.filter(r=>r.verified).length
  const revenue=rows.reduce((a,r)=>a+r.amount,0)
  function choose(k) {setTab('clinics');filter(k);search('');show(20)}
  const tabs=[['clinics','العيادات',Building2],['issues','مشاكل الدفع',CreditCard],['events','سجل التعديلات',History]]
  const options={all:'كل الحالات',today:'نشطت اليوم',idle:'بلا نشاط منذ 7 أيام',soon:'تنتهي خلال 7 أيام',pending:'طلب معلّق',failed:'آخر حدث دفع متعثّر',...states}
  const cards=[['all','عيادات مسجّلة',Building2],['today','نشطت اليوم',Activity],['paid','مدفوعة وفعّالة',CircleDollarSign],['trial','تجارب جارية',Users],['expired','انتهى الوصول',Clock3]]
  return <>
    <header><div className="wrap line"><Brand/><div className="tools"><span className="badge"><ShieldCheck size={17}/> إدارة المالك</span>
      <button disabled={busy} onClick={()=>execute('logout')}><LogOut size={16}/> خروج</button></div></div></header>
    <main className="wrap content">
      <div className="line heading"><div><h1>نظرة عامة</h1><small>آخر تحديث {stamp(data.now)} · توقيت فلسطين</small></div>
        <button disabled={busy} onClick={()=>execute('overview')}><RefreshCw size={15}/> تحديث</button>
      </div>
      <div className="stats">{cards.map(([k,label,Icon])=><button key={k} className={'stat '+(status===k&&tab==='clinics'?'active':'')} onClick={()=>choose(k)}>
        <span><Icon size={17}/>{label}</span><b>{count(k)}</b></button>)}</div>
      <div className="overview">
        <Trend days={data.days}/>
        <section className="panel finance"><h2>قيمة آخر الدفعات الموثّقة</h2><b dir="ltr">{money(revenue)}</b>
          <p>آخر دفعة صالحة لكل عيادة، مع استبعاد الدفعات الملغاة والتجارب. لا يشمل كل التجديدات السابقة.</p>
          <div className="line"><span>عيادات دفعت من المسجّلين</span><strong>{verified} من {rows.length} · {rows.length?(100*verified/rows.length).toFixed(1):0}%</strong></div>
        </section>
      </div>
      <nav>{tabs.map(([k,label,Icon])=><button key={k} aria-pressed={tab===k} onClick={()=>setTab(k)}><Icon size={16}/>{label}</button>)}</nav>
      {message && <p role="status"><Check size={16}/>{message}</p>}
      {error && !selected && <p role="alert">{error}</p>}
      {tab!=='clinics' ? <Log rows={rows} isIssue={tab==='issues'} items={data[tab]}/> :
      <section className="panel table">
        <div className="toolbar"><label className="search"><Search size={18}/><input type="search" aria-label="بحث" placeholder="اسم العيادة أو البريد الإلكتروني" value={q} onChange={e=>{search(e.target.value);show(20)}}/></label>
          <select aria-label="حالة العيادة" value={status} onChange={e=>{filter(e.target.value);show(20)}}>{Object.entries(options).map(([k,v])=><option key={k} value={k}>{v} ({count(k)})</option>)}</select>
          <small>{visible.length} نتيجة</small>
        </div>
        <div className="grid head"><span>العيادة وحساب المالك</span><span>الحالة</span><span>آخر نشاط</span><span>انتهاء الوصول</span><span>التسجيل</span></div>
        {visible.slice(0,limit).map(row=><button className="grid row" key={row.id} onClick={()=>{clear();select(row)}}>
          <Identity row={row}/><Status row={row}/><time data-label="آخر نشاط">{row.seen?stamp(row.seen):'لا يوجد نشاط مسجّل'}</time>
          <time data-label="الانتهاء" className={soon(row)?'warn':''}>{stamp(row.ends,false)}</time>
          <time data-label="التسجيل">{stamp(row.created,false)}</time><ArrowLeft size={17}/>
        </button>)}
        {!visible.length && <p className="empty">ما في عيادات مطابقة.</p>}
        {limit<visible.length && <button className="more" onClick={()=>show(limit+30)}>عرض المزيد</button>}
      </section>}
      <footer>تنتهي جلسة الإدارة في {stamp(data.expires)} · لا تعرض هذه اللوحة سجلات المرضى.</footer>
    </main>
    {selected && <ClinicDialog row={selected} close={()=>{clear();select(null)}} busy={busy} error={error}
      execute={async (...args)=>{if(await execute(...args))select(null)}}/>}
  </>
}
function App() {
  const [data,setData]=useState(null)
  const [busy,setBusy]=useState(true)
  const [error,setError]=useState('')
  const [message,setMessage]=useState('')
  const generation=useRef(0)
  function lock() {generation.current++;setData(null);setMessage('');setError('');setBusy(false)}
  function clear(){setError('');setMessage('')}
  async function execute(action,args={},initial=false) {
    const id=++generation.current
    setBusy(true);clear()
    if(action==='logout')setData(null)
    try {
      const response=await call(action,args)
      if (id!==generation.current || action==='logout') return
      const next=action==='overview'?response:await call('overview')
      if (id!==generation.current) return
      setData(next)
      if(actions[action])setMessage('تم '+actions[action]+' · انتهاء الوصول '+stamp(response.ends))
      return true
    } catch(err) {
      if(id!==generation.current)return
      const code=err.message
      if(['owner','expired','denied','locked'].includes(code))setData(null)
      if(!initial || !['owner','expired'].includes(code))setError(errors[code]||errors.unavailable)
    } finally {if(id===generation.current)setBusy(false)}
  }
  useEffect(()=>{
    execute('overview',{},true)
    const auth=supabase?.auth.onAuthStateChange(event=>{if(event==='SIGNED_OUT')lock()})
    const restore=e=>{if(e.persisted)location.reload()}
    window.addEventListener('pagehide',lock)
    window.addEventListener('pageshow',restore)
    return ()=>{auth?.data.subscription.unsubscribe();window.removeEventListener('pagehide',lock);window.removeEventListener('pageshow',restore)}
  },[])
  useEffect(()=>{
    if(!data)return
    const timer=setTimeout(lock,Math.max(0,Date.parse(data.expires)-Date.parse(data.now)))
    return ()=>clearTimeout(timer)
  },[data])
  return data ? <Dashboard {...{data,execute,busy,error,message,clear}}/> : <Login {...{busy,error,execute}}/>
}
class OwnerScreen extends React.Component {
  state = { failed:false }
  static getDerivedStateFromError() { return {failed:true} }
  render() {
    if (!this.state.failed) return <App/>
    return <main className="gate"><section className="login">
      <Brand/><h1>لوحة المالك</h1>
      <p role="alert">تعذّر عرض اللوحة. أعد تحميل الصفحة للمحاولة من جديد.</p>
      <button type="button" className="primary" onClick={()=>location.reload()}>إعادة تحميل اللوحة</button>
    </section></main>
  }
}
createRoot(document.getElementById('root')).render(<OwnerScreen/>)
