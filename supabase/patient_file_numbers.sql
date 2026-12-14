-- Run after profile_permissions.sql. No patient record is renumbered.
begin;
set local lock_timeout = '5s';
lock table public.patients in share row exclusive mode;

create or replace function dentalcloud_private.file_number_key(n text)
returns text language sql immutable strict set search_path = '' as $$
  select nullif(lower(regexp_replace(translate(n,'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),
    '^[[:space:]]+|[[:space:]]+$','','g')),'')
$$;

-- One reservation per clinic and normalized number. A pre-existing conflict
-- retains all its holders until the clinic explicitly corrects their numbers.
create table if not exists dentalcloud_private.patient_number_keys (
  clinic_id uuid not null,
  number_key text not null,
  holders bigint not null check (holders >= 0),
  primary key (clinic_id, number_key)
);
create table if not exists dentalcloud_private.patient_number_counters (
  clinic_id uuid primary key references public.clinics(id) on delete cascade,
  last_number bigint not null
);
alter table dentalcloud_private.patient_number_keys enable row level security;
alter table dentalcloud_private.patient_number_counters enable row level security;
revoke all on dentalcloud_private.patient_number_keys, dentalcloud_private.patient_number_counters
  from public, anon, authenticated;

insert into dentalcloud_private.patient_number_keys (clinic_id,number_key,holders)
select clinic_id, n, count(*) from (
  select clinic_id, dentalcloud_private.file_number_key(data->>'fileNo') n from public.patients
) p where n is not null group by clinic_id,n
on conflict (clinic_id,number_key) do update set holders=excluded.holders;

-- Do not let long external identifiers or leading-zero codes shift the sequence.
insert into dentalcloud_private.patient_number_counters (clinic_id,last_number)
select clinic_id, greatest(1000,max(number_key::bigint))
from dentalcloud_private.patient_number_keys where number_key ~ '^[1-9][0-9]{3,7}$'
group by clinic_id on conflict (clinic_id) do nothing;

create or replace function dentalcloud_private.assign_patient_number()
returns trigger language plpgsql security definer set search_path = '' as $$
declare existing text; candidate bigint;
begin
  if dentalcloud_private.file_number_key(new.data->>'fileNo') is not null then return new; end if;
  if tg_op = 'UPDATE' then
    existing := old.data->>'fileNo';
  else
    -- Row lock covers retries of a committed insert, concurrent clients and
    -- multi-row statements. Do not consume a number for a repeated UUID.
    insert into dentalcloud_private.patient_number_counters values(new.clinic_id,1000)
      on conflict (clinic_id) do nothing;
    select last_number into candidate from dentalcloud_private.patient_number_counters
      where clinic_id=new.clinic_id for update;
    select data->>'fileNo' into existing from public.patients
      where id=new.id and clinic_id=new.clinic_id;
    if not found then
      loop
        candidate := candidate+1;
        exit when not exists (select 1 from dentalcloud_private.patient_number_keys
          where clinic_id=new.clinic_id and number_key=candidate::text)
          and not exists (select 1 from public.patients where clinic_id=new.clinic_id
            and dentalcloud_private.file_number_key(data->>'fileNo')=candidate::text);
      end loop;
      update dentalcloud_private.patient_number_counters set last_number=candidate
        where clinic_id=new.clinic_id;
      existing := candidate::text;
    end if;
  end if;
  if existing is not null then new.data := jsonb_set(new.data,'{fileNo}',to_jsonb(existing)); end if;
  return new;
end $$;

-- AFTER runs only for the row actually written, including ON CONFLICT UPDATE.
-- A competing reservation rolls back the entire statement, including imports.
create or replace function dentalcloud_private.reserve_patient_number()
returns trigger language plpgsql security definer set search_path = '' as $$
declare previous text; requested text;
begin
  if tg_op <> 'INSERT' then previous := dentalcloud_private.file_number_key(old.data->>'fileNo'); end if;
  if tg_op <> 'DELETE' then requested := dentalcloud_private.file_number_key(new.data->>'fileNo'); end if;
  if tg_op='UPDATE' and old.clinic_id=new.clinic_id and previous is not distinct from requested then
    return null;
  end if;
  if requested is not null then
    insert into dentalcloud_private.patient_number_keys values(new.clinic_id,requested,1)
      on conflict (clinic_id,number_key) do nothing;
    if not found then raise exception 'patient_file_number_taken' using errcode='23505'; end if;
  end if;
  if previous is not null then
    update dentalcloud_private.patient_number_keys set holders=holders-1
      where clinic_id=old.clinic_id and number_key=previous;
    delete from dentalcloud_private.patient_number_keys
      where clinic_id=old.clinic_id and number_key=previous and holders=0;
  end if;
  return null;
end $$;

revoke execute on function dentalcloud_private.assign_patient_number(),
  dentalcloud_private.reserve_patient_number() from public, anon, authenticated;
create or replace trigger zz_assign_patient_number before insert or update of data,clinic_id
  on public.patients for each row execute function dentalcloud_private.assign_patient_number();
create or replace trigger reserve_patient_number after insert or update of data,clinic_id or delete
  on public.patients for each row execute function dentalcloud_private.reserve_patient_number();

-- Return the canonical saved JSON to staff, still through profile_read_record.
do $$
declare
  def text := pg_get_functiondef('public.clinic_profile_save(text,jsonb)'::regprocedure);
  original text := 'on conflict(id) do update set data=excluded.data'',p_table) using rid,cid,saved;';
  patched text := 'on conflict(id) do update set data=excluded.data returning data'',p_table) into saved using rid,cid,saved;';
begin
  if strpos(def,original)>0 then execute replace(def,original,patched);
  elsif strpos(def,patched)=0 then raise exception 'Check clinic_profile_save version'; end if;
end $$;
commit;
