// Local, disposable browser review backed by real PostgreSQL permission RPCs.
// No production credentials, auth accounts, network writes or persistent data.
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { PGlite } from '@electric-sql/pglite'
import { setup, asUser, ids } from '../tests/helpers/securityFixture.mjs'
import { defaultPermissions } from '../shared/profilePermissions.js'
const root=process.cwd(), db=new PGlite()
await setup(db)
for(const name of ['subscription_enforcement','clinic_expenses','clinic_profiles','clinic_profile_shared_patients','administration_discount','loyalty','loyalty_push','dicom_storage','profile_permissions']) await db.exec(await readFile(path.join(root,'supabase',name+'.sql'),'utf8'))
await db.query(`update public.clinics set data=data||$1 where id=$2`,[JSON.stringify({name:'عيادة الاختبار المحلي',nameAr:'عيادة الاختبار المحلي',subscriptionProvider:'manual',paidThrough:'2099-01-01',settings:{currency:'JOD'}}),ids.clinicA])
await db.query(`update public.doctors set data=data||jsonb_build_object('name',case when id=$1 then 'د. صاحب العيادة' else 'د. بروفايل تجريبي محلي' end,'email','preview@example.invalid') where clinic_id=$2`,[ids.ownerA,ids.clinicA])
await db.query('insert into public.clinic_profiles(user_id,clinic_id) values($1,$2)',[ids.member,ids.clinicA])
await db.query(`update public.patients set data=$1 where id=$2`,[JSON.stringify({name:'مريض الاختبار المحلي',nameAr:'مريض الاختبار المحلي',fileNo:'1001',assignedDoctorId:ids.ownerA,complaint:'متابعة',history:{medical:{},dental:{},systems:{}},exam:{},photos:[],openingBalance:{amount:20,currency:'JOD',confirmed:true}}),ids.patientA])
await asUser(db,ids.ownerA)
await db.query("select public.save_loyalty_program(true,5,'تنظيف مجاني','[\"general\"]')")
const tables={patients:'patients',toothRecords:'tooth_records',appointments:'appointments',payments:'payments',lab_orders:'lab_orders',expenses:'clinic_expenses',suggestions:'suggestions'}
const rpc=async(name,args=[]) => (await db.query(`select public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')}) result`,args)).rows[0].result
const bridge=`
export async function call(op,params={}) { const r=await fetch('/__permissions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({actor:sessionStorage.getItem('permission-preview-actor')||'owner',op,...params})});const d=await r.json();if(!r.ok)throw Error(d.error);return d; }
export const backend={mode:'cloud',genId:()=>crypto.randomUUID(),restore:()=>call('restore'),bootstrap:()=>call('bootstrap'),
save:(table,obj)=>call('save',{table,obj}),remove:(table,id)=>call('delete',{table,id}),saveClinic:(_,patch)=>call('clinic',{patch}),
importPatients:patients=>call('rpc',{name:'clinic_profile_import',args:[patients]}),
sharedAppointments:()=>call('appointments'),signOut:async()=>{},onAuthEvent:()=>({data:{subscription:{unsubscribe(){}}}})};
export const backendMode='cloud';
export const supabase={auth:{getSession:async()=>({data:{session:null}}),updateUser:async()=>({data:{},error:null})},from:table=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:await call('program'),error:null})})})})};
`
let chain=Promise.resolve()
const server=await createServer({root,configFile:false,envDir:path.join(root,'nonexistent-preview-env'),plugins:[react(),{
 name:'isolated-permission-review',enforce:'pre',resolveId(id){if(id==='permissions:bridge')return '\0permissions:bridge'},load(id){if(id==='\0permissions:bridge')return bridge},
 transform(code,id){
  if(id.endsWith('/lib/backend.js'))return "export { backend, backendMode } from 'permissions:bridge'"
  if(id.endsWith('/lib/clinicProfiles.js'))return "import {call} from 'permissions:bridge';\n"+code.replace('export async function manageProfiles(input) {',"export async function manageProfiles(input) { return call('manage',{input});").replace('export async function profileRPC(name, args = {}) {',"export async function profileRPC(name, args = {}) { return call('rpc',{name,args:Object.values(args)});")
  if(id.endsWith('/components/LoyaltySettings.jsx'))return code.replace("from '../lib/supabaseClient'","from 'permissions:bridge'")
  if(id.endsWith('/lib/loyaltyApi.js'))return "import {call} from 'permissions:bridge'; export const loyaltyRpc=(name,params)=>call('rpc',{name,args:Object.values(params||{})});\n"+code.slice(code.indexOf('export function loyaltyError'))
 },configureServer(vite){vite.middlewares.use((req,res,next)=>{
  if(req.url!=='/__permissions')return next()
  chain=chain.catch(()=>{}).then(async()=>{
   res.setHeader('Content-Type','application/json')
   try{
    let raw='';for await(const chunk of req)raw+=chunk;const b=JSON.parse(raw)
    const uid=b.actor==='staff'?ids.member:ids.ownerA;await asUser(db,uid)
    let data
    if(b.op==='restore')data=await rpc('clinic_profile_context')
    else if(b.op==='bootstrap'){
     const ctx=await rpc('clinic_profile_context');data={clinic:ctx.clinic,doctors:[],patients:[],toothRecords:[],appointments:[],payments:[],suggestions:[],labOrders:[],expenses:[]}
     for(const [table,key]of [['doctors','doctors'],['patients','patients'],['tooth_records','toothRecords'],['appointments','appointments'],['payments','payments'],['lab_orders','labOrders'],['clinic_expenses','expenses'],['suggestions','suggestions']]) data[key]=(await rpc('clinic_profile_rows',[table])).rows.filter(row=>!row._restricted)
    }else if(b.op==='manage'){
     if(uid!==ids.ownerA)throw Error('owner_required')
     if(b.input.action==='permissions')data=await rpc('clinic_profile_set_permissions',[b.input.id,JSON.stringify(b.input.permissions)])
     else if(b.input.action==='list'){
      const docs=(await db.query('select id,data,created_at from public.doctors where clinic_id=$1',[ids.clinicA])).rows
      const custom=(await db.query('select user_id,permissions from public.clinic_profile_permissions where clinic_id=$1',[ids.clinicA])).rows
      data={ok:true,profiles:docs.map(d=>({...d.data,id:d.id,owner:d.id===ids.ownerA,active:true,createdAt:d.created_at,permissions:custom.find(p=>p.user_id===d.id)?.permissions||defaultPermissions(d.data.role),customPermissions:custom.some(p=>p.user_id===d.id)}))}
     }else throw Error('Preview supports permission changes only')
    }else if(b.op==='rpc'){
     const allow=['clinic_profile_import','clinic_profile_assign','get_loyalty_card','save_loyalty_program','set_loyalty_push_settings','rotate_loyalty_token','redeem_loyalty_reward']
     if(!allow.includes(b.name))throw Error('Unknown RPC')
     data=await rpc(b.name,b.args.map(v=>v&&typeof v==='object'?JSON.stringify(v):v))
    }else if(b.op==='save')data=await rpc('clinic_profile_save',[tables[b.table],JSON.stringify(b.obj)])
    else if(b.op==='delete')data=await rpc('clinic_profile_delete',[tables[b.table],b.id])
    else if(b.op==='clinic')data=await rpc('clinic_profile_update_clinic',[JSON.stringify(b.patch)])
    else if(b.op==='appointments')data=(await rpc('clinic_profile_rows',['appointments'])).rows
    else if(b.op==='program')data=(await db.query('select enabled,target,reward,categories,push_review,push_appointment from public.loyalty_programs where clinic_id=$1',[ids.clinicA])).rows[0]||null
    else throw Error('Unknown preview operation')
    res.end(JSON.stringify(data))
   }catch(e){res.statusCode=400;res.end(JSON.stringify({error:e.message}));console.error(e.message)}
  })
 })}
}],define:{'import.meta.env.VITE_ENABLE_LOCAL_MODE':'"false"','import.meta.env.VITE_SUPABASE_URL':'""','import.meta.env.VITE_SUPABASE_ANON_KEY':'""'},server:{host:'127.0.0.1',port:5248,strictPort:true}})
await server.listen();console.log('Permission review: http://127.0.0.1:5248/settings?section=doctors (memory-only database)')
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{await server.close();await db.close();process.exit(0)})
