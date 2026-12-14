import { ApiError, bodyJSON, database, uuid } from './loyaltyAccess.js'
import { deviceTokenHash as sha256 } from './clinicProfileAuth.js'
import { getPaidThrough, hasVerifiedPaidAccess, savedVerifiedPayment, paymentIsRevoked } from '../../src/lib/entitlement.js'
import { subscriptionPlan } from '../../src/lib/subscriptionPlans.js'

const OWNER = '0a63e0c92d3dc6a4f0a0daf8635d7355b6d16cca0eb51c0e5e679e5bd9788194'
const origin = 'https://dentalcloudapp.com'
const headers = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
}
const html = `<!doctype html><html lang="ar" dir="rtl"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer">
<title>إدارة DentalCloud</title><link rel="icon" href="/logo.png">
<link rel="stylesheet" href="/desk.css"><script defer src="/assets/owner-panel.js"></script>
</head><body><div id="root"><main class="gate"><section class="login">
<div class="brand" dir="ltr"><img src="/logo.png" alt="">Dental<span>Cloud</span></div>
<h1>لوحة المالك</h1><p role="status">جارٍ فتح اللوحة…</p>
<noscript><p>تحتاج اللوحة إلى JavaScript لفتح شاشة الدخول.</p></noscript>
<p>إذا تأخّر ظهور شاشة الدخول، <a href="">أعد تحميل اللوحة</a>.</p>
</section></main></div></body></html>`
const cookie = (token='') => '__Host-dcDesk='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+(token ? '1200' : '0')
const json = (data,status=200,setCookie) => new Response(JSON.stringify(data), {
  status, headers: { ...headers, 'Content-Type': 'application/json', ...(setCookie ? {'Set-Cookie':setCookie} : {}) },
})
const fail = (error,status) => json({error},status)
const notFound = () => new Response('Not found',{status:404,headers})

async function authenticate(env, bearer) {
  if (!/^Bearer [a-zA-Z0-9._-]+$/.test(bearer) || bearer.length>10000) return null
  const res = await fetch(env.SUPABASE_URL.replace(/\/$/,'')+'/auth/v1/user',{
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,Authorization:bearer},
    // Older Pages runtimes reject redirect: 'error' before making the request.
    // Inspect the response ourselves so neither auth header can be forwarded.
    redirect:'manual', signal:AbortSignal.timeout(10000),
  })
  if (!res.ok) {
    if (res.status<400 || res.status>=500) throw new ApiError('unavailable',503)
    return null
  }
  const user = await res.json()
  if (!uuid(user.id) || !user.email_confirmed_at || await sha256((user.email||'').trim().toLowerCase())!==OWNER) return null
  // Only inspect claims after Supabase validates the bearer. The database also
  // checks the actual auth.sessions row and the provisioned immutable user ID.
  try {
    const { sub, session_id:session } = JSON.parse(atob(bearer.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')))
    return sub===user.id && uuid(session) ? { id:user.id,session } : null
  } catch { return null }
}

const date = value => typeof value==='string' && Number.isFinite(Date.parse(value)) ? value : null
export function overview(data) {
  const now = Date.parse(data.now)
  const seenPayments = new Set()
  const clinics = data.clinics.map(({id,name,email,created,seen,revision,actions,pending,billing})=>{
    const b = { ...billing }
    if (!Array.isArray(b.subscriptionRevokedPayments)) b.subscriptionRevokedPayments=[]
    b.subscriptionRevokedPayments=b.subscriptionRevokedPayments.filter(Boolean)
    const payment = savedVerifiedPayment(b)
    const plan = payment && subscriptionPlan(payment.planId)
    const verified = Boolean(plan && date(payment.time) && Date.parse(payment.time)<=now+300000
      && payment.currency==='USD' && Number(payment.amount)===plan.price && !paymentIsRevoked(b,payment))
    const paymentKey = payment?.id || id+':'+payment?.time
    const amount = verified && !seenPayments.has(paymentKey) ? plan.price : 0
    if (verified) seenPayments.add(paymentKey)
    const paid = hasVerifiedPaidAccess(b,now)
    const trialEnd = date(b.trialEndsAt)
    const state = b.tier==='student' ? 'student'
      : paid ? (verified ? 'paid' : 'other')
      : Date.parse(trialEnd)>now ? 'trial'
      : (trialEnd || b.trialStartedAt || b.paidThrough || b.paidAt || b.subscriptionLastPaidAt) ? 'expired'
      : 'new'
    const ends = paid ? date(getPaidThrough(b)) : state==='trial' ? trialEnd
      : [trialEnd,date(getPaidThrough(b))].filter(Boolean).sort((a,b)=>Date.parse(b)-Date.parse(a))[0] || null
    return {id,name,email,created,seen,revision,actions,pending,state,ends,verified,amount,
      paidAt:verified ? payment.time : null, monthly:verified && plan.id==='pro_monthly',
      failed:/PAYMENT[._](FAILED|DENIED)/i.test(String(b.subscriptionLastEvent||''))}
  })
  return { clinics, now:data.now, expires:data.expires, days:data.days, issues:data.issues, events:data.events }
}

export async function handleConsole({request,env,params},routeDigest) {
  const url = new URL(request.url)
  const key = params?.key
  if (url.origin!==origin || !/^[a-f0-9]{64}$/.test(key) || url.pathname!=='/api/desk/'+key
      || url.search || await sha256(key)!==routeDigest) return notFound()
  try {
    const db = database(env)
    if (request.method==='GET') {
      const authOrigin = new URL(env.SUPABASE_URL).origin
      return new Response(html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8',
        'Content-Security-Policy':`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' ${authOrigin}; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`}})
    }
    if (request.method!=='POST' || request.headers.get('Origin')!==origin) return notFound()
    const body = await bodyJSON(request,2048)
    const {action} = body
    const edit = ['grant','extend','stop'].includes(action)
    if (!edit && !['login','logout','overview'].includes(action)) return fail('invalid',400)
    const user = await authenticate(env,request.headers.get('Authorization')||'')
    if (!user) return fail('owner',403)
    const login = action==='login'
    const token = login ? Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('')
      : request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-dcDesk=([a-f0-9]{64})(?:;|$)/)?.[1]
    if (!token) return fail('expired',401)
    const args = {p_user:user.id,p_session:user.session,p_action:action,p_token:await sha256(user.session+':'+token)}
    if (login) {
      if (typeof body.username!=='string' || typeof body.password!=='string' || !body.password
        || body.username.length>100 || body.password.length>256) return fail('invalid',400)
      args.p_proof=await sha256(JSON.stringify([key,body.username.trim(),body.password]))
    }
    if (edit) {
      if (!uuid(body.id) || !(body.revision===null || uuid(body.revision))
        || typeof body.reason!=='string' || body.reason.trim().length<3 || body.reason.length>180) return fail('invalid',400)
      Object.assign(args,{p_clinic:body.id,p_revision:body.revision,p_reason:body.reason.trim()})
    }
    const result = await db('rpc/owner_console','POST',args)
    if (result?.error) {
      const codes={locked:429,denied:403,expired:401,changed:409,protected:409,invalid:400}
      return fail(result.error,codes[result.error]||403)
    }
    if (action==='overview') return json(overview(result))
    if (result?.ok!==true) return fail('unavailable',503)
    return json({ok:true,ends:result.ends},200,login ? cookie(token) : action==='logout' ? cookie() : null)
  } catch (err) {
    if (err instanceof ApiError && err.status<500) return fail('invalid',err.status)
    return fail('unavailable',503)
  }
}
