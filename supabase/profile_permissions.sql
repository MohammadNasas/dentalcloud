-- Apply after clinic_profile_shared_patients, administration_discount, loyalty_push and dicom_storage.
-- Existing profiles keep their previous defaults until the owner saves a custom map.
begin;
create table if not exists public.clinic_profile_permissions (
  user_id uuid primary key references public.doctors(id) on delete cascade,
  clinic_id uuid not null references public.clinics(id),
  permissions jsonb not null,
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
alter table public.clinic_profile_permissions enable row level security;
revoke all on public.clinic_profile_permissions from public,anon,authenticated;
grant select on public.clinic_profile_permissions to authenticated;
grant all on public.clinic_profile_permissions to service_role;
drop policy if exists owner_read on public.clinic_profile_permissions;
create policy owner_read on public.clinic_profile_permissions for select to authenticated using(dentalcloud_private.owns_clinic(clinic_id));

create or replace function dentalcloud_private.permission_catalog()
returns jsonb language sql immutable set search_path='' as $$ select '{"patients.view":{"enabled":true,"requires":[]},"patients.all":{"enabled":true,"requires":["patients.view"]},"patients.create":{"enabled":true,"requires":["patients.view"]},"patients.edit":{"enabled":true,"requires":["patients.view"]},"patients.delete":{"enabled":false,"requires":["patients.view"]},"patients.assign":{"enabled":false,"requires":["patients.view"]},"patients.export":{"enabled":true,"requires":["patients.view"]},"clinical.view":{"enabled":true,"requires":["patients.view"]},"clinical.edit":{"enabled":true,"requires":["clinical.view"]},"treatments.view":{"enabled":true,"requires":["patients.view"]},"treatments.create":{"enabled":true,"requires":["treatments.view"]},"treatments.edit":{"enabled":true,"requires":["treatments.view"]},"treatments.delete":{"enabled":false,"requires":["treatments.view"]},"images.view":{"enabled":true,"requires":["patients.view"]},"images.manage":{"enabled":true,"requires":["images.view"]},"consent.view":{"enabled":true,"requires":["patients.view"]},"consent.edit":{"enabled":true,"requires":["consent.view"]},"payments.view":{"enabled":true,"requires":["patients.view","treatments.view"]},"payments.create":{"enabled":true,"requires":["payments.view"]},"payments.delete":{"enabled":false,"requires":["payments.view"]},"discounts.manage":{"enabled":true,"requires":["payments.view"]},"appointments.view":{"enabled":true,"requires":["patients.view"]},"appointments.create":{"enabled":true,"requires":["appointments.view"]},"appointments.edit":{"enabled":true,"requires":["appointments.view"]},"appointments.delete":{"enabled":false,"requires":["appointments.view"]},"lab.view":{"enabled":true,"requires":["patients.view"]},"lab.create":{"enabled":true,"requires":["lab.view"]},"lab.edit":{"enabled":true,"requires":["lab.view"]},"lab.delete":{"enabled":false,"requires":["lab.view"]},"labs.manage":{"enabled":false,"requires":["lab.view"]},"expenses.view":{"enabled":false,"requires":[]},"expenses.create":{"enabled":false,"requires":["expenses.view"]},"expenses.edit":{"enabled":false,"requires":["expenses.view"]},"expenses.delete":{"enabled":false,"requires":["expenses.view"]},"finances.view":{"enabled":false,"requires":["payments.view","expenses.view","patients.all"]},"reports.view":{"enabled":false,"requires":["finances.view","treatments.view","appointments.view"]},"dashboard.view":{"enabled":false,"requires":["finances.view","treatments.view","appointments.view"]},"instructions.view":{"enabled":true,"requires":[]},"instructions.manage":{"enabled":false,"requires":["instructions.view"]},"loyalty.view":{"enabled":true,"requires":["patients.view"]},"loyalty.manage":{"enabled":true,"requires":["loyalty.view"]},"loyalty.redeem":{"enabled":true,"requires":["loyalty.view","appointments.view"]},"loyalty.settings":{"enabled":false,"requires":["loyalty.view"]},"reminders.manage":{"enabled":false,"requires":["loyalty.view"]},"clinic.manage":{"enabled":false,"requires":[]},"prices.manage":{"enabled":false,"requires":[]},"data.import":{"enabled":false,"requires":["patients.create","clinical.edit","discounts.manage"]},"data.export":{"enabled":false,"requires":["patients.export"]},"suggestions.create":{"enabled":false,"requires":[]}}'::jsonb $$;

create or replace function dentalcloud_private.profile_permissions(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb; role_name text;
begin
  select p.permissions into result from public.clinic_profile_permissions p join public.doctors d on d.id=p.user_id and d.clinic_id=p.clinic_id where p.user_id=p_user;
  if result is not null then return result; end if;
  select data->>'role' into role_name from public.doctors where id=p_user;
  select jsonb_object_agg(key,case when key='patients.all' then to_jsonb(coalesce(role_name='doctor',false)) else value->'enabled' end)
    into result from jsonb_each(dentalcloud_private.permission_catalog());
  return coalesce(result,'{}');
end $$;
create or replace function dentalcloud_private.profile_can(p_key text)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare cid uuid:=public.current_clinic_id(); catalog jsonb:=dentalcloud_private.permission_catalog(); permissions jsonb; dependency text;
begin
  if auth.uid() is null or cid is null or not (catalog ? p_key) then return false; end if;
  if dentalcloud_private.owns_clinic(cid) then return true; end if;
  permissions:=dentalcloud_private.profile_permissions(auth.uid());
  if permissions->p_key is distinct from 'true'::jsonb then return false; end if;
  for dependency in select jsonb_array_elements_text(catalog->p_key->'requires') loop
    if not dentalcloud_private.profile_can(dependency) then return false; end if;
  end loop;
  return true;
end $$;
create or replace function dentalcloud_private.require_profile_permission(p_key text,p_write boolean default true)
returns void language plpgsql stable security definer set search_path='' as $$
begin
  if not dentalcloud_private.profile_can(p_key) or (p_write and dentalcloud_private.access_level(public.current_clinic_id())<1) then
    raise exception 'Profile permission required: %',p_key using errcode='42501';
  end if;
end $$;
create or replace function public.clinic_profile_set_permissions(p_doctor uuid,p_permissions jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare cid uuid:=public.current_clinic_id(); catalog jsonb:=dentalcloud_private.permission_catalog(); k text; v jsonb; dep text;
begin
  perform public.clinic_profile_can_manage();
  if p_doctor=auth.uid() or not exists(select 1 from public.doctors d where d.id=p_doctor and d.clinic_id=cid and not (d.data ? 'profileDeletedAt')) then
    raise exception 'Unknown staff profile' using errcode='42501'; end if;
  if jsonb_typeof(p_permissions) is distinct from 'object' or (select count(*) from jsonb_object_keys(p_permissions))<>(select count(*) from jsonb_object_keys(catalog)) then
    raise exception 'Invalid permissions' using errcode='22023'; end if;
  for k,v in select * from jsonb_each(p_permissions) loop
    if not(catalog ? k) or jsonb_typeof(v)<>'boolean' then raise exception 'Invalid permission' using errcode='22023'; end if;
    if v='true'::jsonb then
      for dep in select jsonb_array_elements_text(catalog->k->'requires') loop
        if p_permissions->dep is distinct from 'true'::jsonb then raise exception 'Missing permission dependency' using errcode='22023'; end if;
      end loop;
    end if;
  end loop;
  insert into public.clinic_profile_permissions(user_id,clinic_id,permissions,updated_by) values(p_doctor,cid,p_permissions,auth.uid())
    on conflict(user_id) do update set permissions=excluded.permissions,updated_by=excluded.updated_by,updated_at=now() where clinic_profile_permissions.clinic_id=cid;
  return jsonb_build_object('ok',true);
end $$;

create or replace function dentalcloud_private.profile_patient_access(p uuid,cid uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select cid=public.current_clinic_id() and exists(select 1 from public.patients where id=p and clinic_id=cid)
    and (dentalcloud_private.owns_clinic(cid) or (dentalcloud_private.profile_can('patients.view') and
      (dentalcloud_private.profile_can('patients.all') or dentalcloud_private.profile_patient_owned(p,cid))))
$$;

create or replace function public.clinic_profile_context()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare cid uuid:=public.current_clinic_id(); c public.clinics; d public.doctors; own boolean; level integer; safe jsonb; settings jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode='42501'; end if;
  if cid is null then return null; end if;
  select * into c from public.clinics where id=cid;
  select * into d from public.doctors where id=auth.uid();
  own:=c.owner_id=auth.uid();
  if own then safe:=c.data;
  else
    level:=dentalcloud_private.access_level(cid);
    safe:=dentalcloud_private.profile_pick(c.data,array['name','nameAr','tier']);
    settings:=dentalcloud_private.profile_pick(coalesce(c.data->'settings','{}'),array['currency','logo','numbering']);
    if dentalcloud_private.profile_can('clinic.manage') then settings:=settings||dentalcloud_private.profile_pick(coalesce(c.data->'settings','{}'),array['appointmentReminders']); end if;
    if dentalcloud_private.profile_can('prices.manage') then settings:=settings||dentalcloud_private.profile_pick(coalesce(c.data->'settings','{}'),array['pricingPlans']); end if;
    if dentalcloud_private.profile_can('payments.view') or dentalcloud_private.profile_can('prices.manage') then safe:=safe||dentalcloud_private.profile_pick(c.data,array['prices','pricingPlanner']); end if;
    if dentalcloud_private.profile_can('instructions.view') then safe:=safe||dentalcloud_private.profile_pick(c.data,array['customInstructions','customSheets']); end if;
    if dentalcloud_private.profile_can('lab.view') then safe:=safe||jsonb_build_object('labs',coalesce(c.data->'labs','[]')); end if;
    safe:=safe||jsonb_build_object('settings',settings,'paid',level>=0,'subscriptionProvider','profile',
      'paidThrough',case when level>=0 then to_jsonb(now()+interval '2 minutes') else to_jsonb(now()-interval '1 minute') end,'trialUsedAt','2000-01-01T00:00:00Z');
  end if;
  return jsonb_build_object('user',(d.data-'passwordHash'-'permissions')||jsonb_build_object('id',d.id,'clinicId',cid,'isOwner',own,'isClinicOwner',own,'staffProfile',not own,
    'permissions',dentalcloud_private.profile_permissions(d.id)), 'clinic',safe||jsonb_build_object('id',cid));
end $$;

create or replace function dentalcloud_private.profile_read_record(p_table text,p_data jsonb,p_id uuid,p_clinic uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare item jsonb:=p_data; pid uuid; finance boolean;
begin
  if dentalcloud_private.owns_clinic(p_clinic) then return item||jsonb_build_object('id',p_id,'clinicId',p_clinic); end if;
  if p_table='doctors' then item:=dentalcloud_private.profile_pick(item,array['name','nameAr','specialty','color','role','profileDeletedAt']);
  else
    pid:=case when p_table='patients' then p_id else nullif(p_data->>'patientId','')::uuid end;
    finance:=dentalcloud_private.profile_can('payments.view') and dentalcloud_private.profile_patient_access(pid,p_clinic);
    if p_table='payments' and not finance then return '{"_restricted":true}'; end if;
    if p_table='lab_orders' and not dentalcloud_private.profile_patient_access(pid,p_clinic) then return '{"_restricted":true}'; end if;
    if p_table='patients' then
      if not dentalcloud_private.profile_can('clinical.view') then
        item:=item-array['complaint','history','exam','orthodontics','perio','plaque','importedHistory','importSource'];
        if p_data ? 'importSource' then item:=item||'{"importSource":{"imported":true}}'; end if;
      end if;
      if not dentalcloud_private.profile_can('images.view') then item:=item-'photos'; end if;
      if not dentalcloud_private.profile_can('consent.view') then item:=item-'consent'; end if;
      if not finance then item:=dentalcloud_private.profile_medical(item)-'importSource'-'importedHistory'; end if;
      item:=item||jsonb_build_object('canViewFinance',finance);
    elsif p_table in ('tooth_records','lab_orders') and not finance then item:=dentalcloud_private.profile_medical(item);
    end if;
  end if;
  return item||jsonb_build_object('id',p_id,'clinicId',p_clinic);
end $$;
create or replace function dentalcloud_private.profile_table_permission(p_table text)
returns text language sql immutable set search_path='' as $$
  select case p_table when 'patients' then 'patients' when 'tooth_records' then 'treatments' when 'appointments' then 'appointments'
    when 'payments' then 'payments' when 'lab_orders' then 'lab' when 'clinic_expenses' then 'expenses' when 'suggestions' then 'suggestions' else null end
$$;
create or replace function public.clinic_profile_rows(p_table text,p_after uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare cid uuid:=public.current_clinic_id(); r record; rows jsonb:='[]'; item jsonb; permission text:=dentalcloud_private.profile_table_permission(p_table);
begin
  if cid is null or auth.uid() is null then raise exception 'Profile unavailable' using errcode='42501'; end if;
  if p_table not in ('doctors','patients','tooth_records','appointments','payments','lab_orders','clinic_expenses','suggestions') then raise exception 'Not allowed' using errcode='42501'; end if;
  if p_table<>'doctors' and not dentalcloud_private.profile_can(case when p_table='suggestions' then 'suggestions.create' else permission||'.view' end) then return '{"rows":[],"next":null}'; end if;
  for r in execute format('select id,data from public.%I where clinic_id=$1 and ($2 is null or id>$2) order by id limit 500',p_table) using cid,p_after loop
    if p_table='suggestions' and not dentalcloud_private.owns_clinic(cid) and r.data->>'userId' is distinct from auth.uid()::text then item:='{"_restricted":true}';
    else item:=dentalcloud_private.profile_read_record(p_table,r.data,r.id,cid); end if;
    rows:=rows||jsonb_build_array(item);
  end loop;
  return jsonb_build_object('rows',rows,'next',case when jsonb_array_length(rows)=500 then r.id else null end);
end $$;

create or replace function dentalcloud_private.patient_field_permission(k text)
returns text language sql immutable set search_path='' as $$ select case
  when k in ('complaint','history','exam','orthodontics','perio','plaque','importedHistory') then 'clinical.edit'
  when k='photos' then 'images.manage' when k='consent' then 'consent.edit'
  when k in ('openingBalance','administrationDiscount') then 'discounts.manage' when k='importSource' then 'data.import' else 'patients.edit' end $$;
create or replace function public.clinic_profile_save(p_table text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare cid uuid:=public.current_clinic_id(); rid uuid; pid uuid; old_data jsonb; incoming jsonb; saved jsonb; keys text[]; existing_cid uuid; permission text; k text; v jsonb;
begin
  if cid is null or auth.uid() is null or dentalcloud_private.access_level(cid)<1 then raise exception 'Active clinic profile required' using errcode='42501'; end if;
  permission:=dentalcloud_private.profile_table_permission(p_table);
  if permission is null or jsonb_typeof(p_data) is distinct from 'object' then raise exception 'Not allowed' using errcode='42501'; end if;
  rid:=(p_data->>'id')::uuid;
  if rid is null then raise exception 'Record ID required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(rid::text,0));
  execute format('select clinic_id,data from public.%I where id=$1 for update',p_table) into existing_cid,old_data using rid;
  if existing_cid is not null and existing_cid<>cid then raise exception 'Not allowed' using errcode='42501'; end if;
  if p_table<>'patients' or old_data is null then perform dentalcloud_private.require_profile_permission(permission||case when old_data is null then '.create' else '.edit' end); end if;
  if p_table not in ('clinic_expenses','suggestions') then
    if p_table='patients' then pid:=rid; else pid:=coalesce(old_data->>'patientId',p_data->>'patientId')::uuid; end if;
    if p_table<>'patients' and not exists(select 1 from public.patients where id=pid and clinic_id=cid) then raise exception 'Unknown patient' using errcode='42501'; end if;
    perform 1 from public.patients where id=pid and clinic_id=cid for update;
    if p_table<>'appointments' and not(p_table='patients' and old_data is null) and not dentalcloud_private.profile_patient_access(pid,cid) then raise exception 'Patient outside profile scope' using errcode='42501'; end if;
    if old_data is not null and p_table<>'patients' and p_data->>'patientId' is distinct from old_data->>'patientId' then raise exception 'Cannot move records between patients' using errcode='42501'; end if;
  end if;
  if p_table='patients' then
    keys:=array['fileNo','name','nameAr','phone','gender','dob','age','occupation','address','complaint','history','exam','orthodontics','perio','plaque','photos','consent','importedHistory','openingBalance','administrationDiscount','importSource'];
    for k,v in select * from jsonb_each(dentalcloud_private.profile_pick(p_data,keys)) loop
      if v is distinct from old_data->k and not(old_data is null and (k in ('fileNo','name','nameAr','phone','gender','dob','age','occupation','address') or v in ('null'::jsonb,'{}'::jsonb,'[]'::jsonb,'""'::jsonb))) then
        perform dentalcloud_private.require_profile_permission(dentalcloud_private.patient_field_permission(k));
      end if;
    end loop;
  elsif p_table='appointments' then
    keys:=array['patientId','doctorId','start','end','reason','step','status','notes','loyaltyCategory','loyaltyExcluded'];
    if not exists(select 1 from public.doctors where id=(p_data->>'doctorId')::uuid and clinic_id=cid) then raise exception 'Unknown doctor'; end if;
    if dentalcloud_private.safe_time(p_data->>'end')<=dentalcloud_private.safe_time(p_data->>'start') or dentalcloud_private.safe_time(p_data->>'start') is null or dentalcloud_private.safe_time(p_data->>'end') is null then raise exception 'Invalid appointment'; end if;
  elsif p_table='tooth_records' then
    keys:=array['patientId','date','status','surfaces','toothId','dentition','type','treatment','treatmentKey','itemKey','name','nameAr','notes','price','kind','label','cariesClass'];
    if coalesce((p_data->>'price')::numeric,0)<0 then raise exception 'Invalid price'; end if;
  elsif p_table='lab_orders' then
    keys:=array['patientId','labId','labName','labPhone','workType','customWorkType','shade','pieces','toothIds','specs','price','paid','dueDate','status'];
    if coalesce((p_data->>'price')::numeric,0)<0 or coalesce((p_data->>'paid')::numeric,0)<0 then raise exception 'Invalid lab amount'; end if;
    if coalesce(p_data->>'status','') not in ('draft','sent','received','completed') then raise exception 'Invalid lab status'; end if;
  elsif p_table='payments' then
    keys:=array['patientId','date','note','methods','amount','currency','method'];
    if coalesce((p_data->>'amount')::numeric,0)<0 then raise exception 'Invalid amount'; end if;
  elsif p_table='clinic_expenses' then
    keys:=array['date','category','description','amount','currency','note'];
    if coalesce((p_data->>'amount')::numeric,0)<=0 or nullif(p_data->>'date','') is null then raise exception 'Invalid expense'; end if;
  else
    keys:=array['text','date'];
    if old_data is not null or nullif(btrim(p_data->>'text'),'') is null then raise exception 'Invalid suggestion'; end if;
  end if;
  if p_table in ('tooth_records','lab_orders') and not dentalcloud_private.profile_can('payments.view') then
    for k,v in select * from jsonb_each(dentalcloud_private.profile_pick(p_data,array['price','paid'])) loop
      if v is distinct from old_data->k and not(old_data is null and coalesce((v#>>'{}')::numeric,0)=0) then raise exception 'Finance permission required' using errcode='42501'; end if;
    end loop;
  end if;
  incoming:=dentalcloud_private.profile_pick(p_data,keys);
  saved:=coalesce(old_data,'{}')||incoming||jsonb_build_object('id',rid,'clinicId',cid,'updatedBy',auth.uid(),'updatedAt',now());
  if old_data is null then saved:=saved||jsonb_build_object('createdBy',auth.uid(),'createdAt',now()); end if;
  if p_table='patients' and old_data is null then saved:=saved||jsonb_build_object('assignedDoctorId',auth.uid()); end if;
  if p_table in ('payments','tooth_records') then saved:=saved||jsonb_build_object('doctorId',coalesce(old_data->>'doctorId',auth.uid()::text)); end if;
  if p_table='suggestions' then saved:=saved||jsonb_build_object('userId',auth.uid(),'userName',(select data->>'name' from public.doctors where id=auth.uid()),'clinicName',(select data->>'name' from public.clinics where id=cid)); end if;
  execute format('insert into public.%I(id,clinic_id,data) values($1,$2,$3) on conflict(id) do update set data=excluded.data returning data',p_table) into saved using rid,cid,saved;
  return dentalcloud_private.profile_read_record(p_table,saved,rid,cid);
end $$;

create or replace function public.clinic_profile_delete(p_table text,p_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare cid uuid:=public.current_clinic_id(); d jsonb; permission text:=dentalcloud_private.profile_table_permission(p_table); child text;
begin
  if permission is null then raise exception 'Not allowed' using errcode='42501'; end if;
  perform dentalcloud_private.require_profile_permission(permission||'.delete');
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  execute format('select data from public.%I where id=$1 and clinic_id=$2 for update',p_table) into d using p_id,cid;
  if d is null then raise exception 'Record unavailable' using errcode='42501'; end if;
  if p_table not in ('appointments','clinic_expenses') and not dentalcloud_private.profile_patient_access(case when p_table='patients' then p_id else (d->>'patientId')::uuid end,cid) then raise exception 'Patient outside profile scope' using errcode='42501'; end if;
  if p_table='patients' then
    foreach child in array array['tooth_records','appointments','payments','lab_orders'] loop
      execute format('delete from public.%I where clinic_id=$1 and data->>''patientId''=$2',child) using cid,p_id::text;
    end loop;
  end if;
  execute format('delete from public.%I where id=$1 and clinic_id=$2',p_table) using p_id,cid;
  return true;
end $$;
create or replace function public.clinic_profile_assign(p_patient uuid,p_doctor uuid)
returns void language plpgsql security definer set search_path='' as $$
declare cid uuid:=public.current_clinic_id();
begin
  perform dentalcloud_private.require_profile_permission('patients.assign');
  if not exists(select 1 from public.doctors where id=p_doctor and clinic_id=cid and not(data ? 'profileDeletedAt')) then raise exception 'Unknown doctor'; end if;
  update public.patients set data=data||jsonb_build_object('assignedDoctorId',p_doctor,'updatedBy',auth.uid(),'updatedAt',now()) where id=p_patient and clinic_id=cid;
  if not found then raise exception 'Unknown patient'; end if;
end $$;
create or replace function public.clinic_profile_import(p_patients jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item jsonb; inserted jsonb:='[]'; cid uuid:=public.current_clinic_id(); rid uuid; skipped integer:=0;
begin
  perform dentalcloud_private.require_profile_permission('data.import');
  if jsonb_typeof(p_patients) is distinct from 'array' or jsonb_array_length(p_patients) not between 1 and 500 or octet_length(p_patients::text)>2097152 then raise exception 'Invalid import'; end if;
  for item in select * from jsonb_array_elements(p_patients) loop
    rid:=(item->>'id')::uuid;
    if item->>'clinicId' is distinct from cid::text or nullif(item#>>'{importSource,fingerprint}','') is null then raise exception 'Invalid import'; end if;
    perform pg_advisory_xact_lock(hashtextextended(rid::text,0));
    if exists(select 1 from public.patients where id=rid and clinic_id<>cid) then raise exception 'Not allowed' using errcode='42501'; end if;
    if exists(select 1 from public.patients where id=rid and clinic_id=cid) then skipped:=skipped+1;
    else inserted:=inserted||jsonb_build_array(public.clinic_profile_save('patients',item)); end if;
  end loop;
  return jsonb_build_object('inserted',inserted,'skipped',skipped);
end $$;

create or replace function public.clinic_profile_update_clinic(p_patch jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare cid uuid:=public.current_clinic_id(); old_data jsonb; k text; v jsonb; permission text; setting text;
begin
  if cid is null or jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'Not allowed' using errcode='42501'; end if;
  if p_patch='{}'::jsonb then return public.clinic_profile_context()->'clinic'; end if;
  select data into old_data from public.clinics where id=cid for update;
  for k,v in select * from jsonb_each(p_patch) loop
    permission:=case when k in ('name','nameAr','settings') then 'clinic.manage' when k in ('prices','pricingPlanner') then 'prices.manage' when k in ('customInstructions','customSheets') then 'instructions.manage' when k='labs' then 'labs.manage' else null end;
    if permission is null then raise exception 'Protected clinic field' using errcode='42501'; end if;
    if k='settings' then
      if jsonb_typeof(v)<>'object' or exists(select 1 from jsonb_object_keys(v) s where s not in ('currency','logo','numbering','appointmentReminders','pricingPlans')) then raise exception 'Protected setting' using errcode='42501'; end if;
      for setting in select jsonb_object_keys(v) loop perform dentalcloud_private.require_profile_permission(case when setting='pricingPlans' then 'prices.manage' else 'clinic.manage' end); end loop;
      old_data:=old_data||jsonb_build_object(k,coalesce(old_data->k,'{}')||v);
    else perform dentalcloud_private.require_profile_permission(permission); old_data:=old_data||jsonb_build_object(k,v); end if;
  end loop;
  update public.clinics set data=old_data where id=cid;
  return public.clinic_profile_context()->'clinic';
end $$;

create or replace function dentalcloud_private.profile_media_write(path text)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare cid uuid:=public.current_clinic_id(); pid uuid;
begin
  if cid is null or split_part(path,'/',1) is distinct from cid::text then return false; end if;
  if dentalcloud_private.owns_clinic(cid) then return true; end if;
  begin pid:=split_part(path,'/',2)::uuid; exception when invalid_text_representation then return false; end;
  return dentalcloud_private.profile_can('images.manage') and dentalcloud_private.profile_patient_access(pid,cid);
end $$;
drop policy if exists profiles_media_read on storage.objects;
create policy profiles_media_read on storage.objects as restrictive for select to authenticated using(
  bucket_id not in ('patient-images','patient-dicom') or (split_part(name,'/',1)=public.current_clinic_id()::text and dentalcloud_private.profile_can('images.view')));

-- Restrict the existing loyalty RPCs without copying or weakening their business rules.
do $permissions$
declare signature text; definition text; key text; marker text;
begin
  for signature,key in select * from (values
    ('public.get_loyalty_card(uuid)','loyalty.view'),('public.rotate_loyalty_token(uuid)','loyalty.manage'),
    ('public.redeem_loyalty_reward(uuid,uuid)','loyalty.redeem'),('public.save_loyalty_program(boolean,integer,text,jsonb)','loyalty.settings'),
    ('public.set_loyalty_push_settings(boolean,boolean)','reminders.manage')) mappings(signature,key) loop
    definition:=pg_get_functiondef(signature::regprocedure);
    marker:=format('perform dentalcloud_private.require_profile_permission(%L',key);
    if position(marker in definition)=0 then
      definition:=regexp_replace(definition,'(?i)\mbegin\M','begin'||chr(10)||format('  perform dentalcloud_private.require_profile_permission(%L,%s);',key,case when key in ('loyalty.view','reminders.manage') then 'false' else 'true' end));
      if key='loyalty.settings' then definition:=replace(definition,'require_loyalty_access(cid,true)','require_loyalty_access(cid,false)'); end if;
      if key='reminders.manage' then
        definition:=replace(definition,'not dentalcloud_private.owns_clinic(cl)','not dentalcloud_private.profile_can(''reminders.manage'')');
        definition:=replace(definition,'require_loyalty_access(cl,true)','require_loyalty_access(cl,false)');
      end if;
      execute definition;
    end if;
  end loop;
end $permissions$;
do $$ declare tbl text; begin
  foreach tbl in array array['loyalty_programs','loyalty_cards','loyalty_stamps','loyalty_redemptions'] loop
    execute format('drop policy if exists profile_permission_read on public.%I',tbl);
    execute format('create policy profile_permission_read on public.%I as restrictive for select to authenticated using(dentalcloud_private.profile_can(''loyalty.view''))',tbl);
  end loop;
end $$;

revoke all on function dentalcloud_private.permission_catalog(),dentalcloud_private.profile_permissions(uuid),dentalcloud_private.profile_can(text),dentalcloud_private.require_profile_permission(text,boolean),dentalcloud_private.profile_read_record(text,jsonb,uuid,uuid),dentalcloud_private.profile_table_permission(text),dentalcloud_private.patient_field_permission(text) from public,anon,authenticated;
grant execute on function dentalcloud_private.profile_can(text) to authenticated;
revoke all on function public.clinic_profile_set_permissions(uuid,jsonb),public.clinic_profile_delete(text,uuid),public.clinic_profile_import(jsonb),public.clinic_profile_update_clinic(jsonb) from public,anon;
grant execute on function public.clinic_profile_set_permissions(uuid,jsonb),public.clinic_profile_delete(text,uuid),public.clinic_profile_import(jsonb),public.clinic_profile_update_clinic(jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
