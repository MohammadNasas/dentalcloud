-- Apply after subscription_enforcement.sql. The private singleton must be
-- provisioned out of band for the existing verified platform owner only.
begin;

create table if not exists dentalcloud_private.console_owner (
  singleton boolean primary key default true check (singleton),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  verifier text not null check (length(verifier) = 60),
  failures integer not null default 0,
  locked_until timestamptz,
  token_hash text,
  expires_at timestamptz
);
create table if not exists dentalcloud_private.console_events (
  id bigint generated always as identity primary key,
  at_time timestamptz not null default now(),
  actor uuid not null,
  clinic_id uuid not null,
  action text not null check (action in ('grant','extend','stop')),
  reason text not null check (length(reason) between 3 and 180),
  previous_end timestamptz,
  new_end timestamptz not null
);
create table if not exists dentalcloud_private.checkout_issues (
  id bigint generated always as identity primary key,
  at_time timestamptz not null default now(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  stage text not null check (stage in ('create','capture')),
  code text not null check (code ~ '^[a-z_]{2,48}$')
);
alter table dentalcloud_private.console_owner enable row level security;
alter table dentalcloud_private.console_events enable row level security;
alter table dentalcloud_private.checkout_issues enable row level security;
revoke all on dentalcloud_private.console_owner, dentalcloud_private.console_events,
  dentalcloud_private.checkout_issues from public, anon, authenticated, service_role;

-- The server supplies the authenticated user. Never trust the checkout's
-- requested clinic ID on its own, and never record provider response bodies.
create or replace function public.record_checkout_issue(p_user uuid, p_clinic uuid, p_stage text, p_code text)
returns void language sql security definer set search_path = '' as $$
  insert into dentalcloud_private.checkout_issues(clinic_id,stage,code)
    select id, p_stage, p_code from public.clinics
    where id=p_clinic and owner_id=p_user and not exists (
      select 1 from dentalcloud_private.checkout_issues
      where clinic_id=p_clinic and stage=p_stage and code=p_code and at_time > now() - interval '1 minute'
    );
$$;
revoke all on function public.record_checkout_issue(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.record_checkout_issue(uuid,uuid,text,text) to service_role;

-- One common eligibility check for the read model and the locked mutation.
-- A grant is not a payment. Never modify a provider agreement, payment proof,
-- lifetime grant, student account, another clinic's trial or the owner's access.
create or replace function dentalcloud_private.console_actions(
  p_clinic uuid, p_owner uuid, p_data jsonb, p_email text, p_admin uuid
) returns text[] language plpgsql stable set search_path = '' as $$
begin
  if p_owner=p_admin or p_email is null or dentalcloud_private.complimentary_owner(p_owner)
    or coalesce(p_data->>'tier','pro') not in ('pro','economy','free','')
    or p_data->'paid'='true'::jsonb or p_data->'subscriptionPaymentVerified'='true'::jsonb
    or nullif(p_data->>'paidThrough','') is not null or nullif(p_data->>'paidAt','') is not null
    or nullif(p_data->>'subscriptionLastPaidAt','') is not null
    or nullif(p_data->>'paypalSubscriptionId','') is not null
    or upper(coalesce(p_data->>'subscriptionStatus','')) in ('ACTIVE','APPROVED','APPROVAL_PENDING','SUSPENDED')
    or exists (select 1 from public.subscription_trials t
      where (t.email=p_email or t.clinic_id=p_clinic)
        and (t.email<>p_email or t.clinic_id<>p_clinic or t.user_id<>p_owner
          or t.status in ('pending','paid') or t.paypal_subscription_id is not null))
  then return array[]::text[]; end if;
  if dentalcloud_private.safe_time(p_data->>'trialEndsAt')>now() then
    return array['extend','stop'];
  end if;
  return array['grant'];
end $$;
revoke all on function dentalcloud_private.console_actions(uuid,uuid,jsonb,text,uuid) from public,anon,authenticated;

create or replace function public.owner_console(
  p_user uuid, p_session uuid, p_token text, p_action text, p_proof text default null,
  p_clinic uuid default null, p_revision text default null, p_reason text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  admin dentalcloud_private.console_owner%rowtype;
  target public.clinics%rowtype;
  mail text;
  prev timestamptz;
  started timestamptz;
  ends timestamptz;
  new_data jsonb;
begin
  select * into admin from dentalcloud_private.console_owner
    where owner_id=p_user for update;
  if not found or p_token is null or p_token !~ '^[a-f0-9]{64}$'
    or not exists (select 1 from auth.sessions s join auth.users u on u.id=s.user_id
      where s.id=p_session and s.user_id=p_user and u.email_confirmed_at is not null
        and u.deleted_at is null and encode(sha256(convert_to(lower(btrim(u.email)),'UTF8')),'hex')
          ='0a63e0c92d3dc6a4f0a0daf8635d7355b6d16cca0eb51c0e5e679e5bd9788194')
    then return '{"error":"denied"}'; end if;
  if p_action='login' then
    if admin.locked_until>now() then return '{"error":"locked"}'; end if;
    if p_proof is null or p_proof !~ '^[a-f0-9]{64}$'
        or extensions.crypt(p_proof,admin.verifier) is distinct from admin.verifier then
      update dentalcloud_private.console_owner set
        failures=case when failures>=4 then 0 else failures+1 end,
        locked_until=case when failures>=4 then now()+interval '15 minutes' end
        where owner_id=p_user;
      return '{"error":"denied"}';
    end if;
    update dentalcloud_private.console_owner set failures=0,locked_until=null,
      token_hash=p_token,expires_at=now()+interval '20 minutes' where owner_id=p_user;
    return '{"ok":true}';
  end if;
  if admin.token_hash is distinct from p_token or admin.expires_at is null or admin.expires_at<=now()
    then return '{"error":"expired"}'; end if;
  if p_action='logout' then
    update dentalcloud_private.console_owner set token_hash=null,expires_at=null where owner_id=p_user;
    return '{"ok":true}';
  end if;

  if p_action='overview' then
    return jsonb_build_object(
      'now',now(),'expires',admin.expires_at,
      'clinics',coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',c.id,'name',left(c.data->>'name',110),'email',u.email,'created',c.created_at,
          'seen',a.seen,'pending',exists(select 1 from public.subscription_trials t
            where t.clinic_id=c.id and t.status='pending'),
          'revision',c.data->>'subscriptionRevision',
          'actions',dentalcloud_private.console_actions(c.id,c.owner_id,c.data,
            case when u.email_confirmed_at is not null then lower(btrim(u.email)) end,p_user),
          'billing',(select jsonb_object_agg(k,v) from jsonb_each(c.data) e(k,v) where k=any(array[
            'tier','paid','paidAt','paidThrough','trialEndsAt','trialStartedAt','manualTrialPaywall',
            'subscriptionProvider','subscriptionPaymentVerified','subscriptionVerifiedPaymentId',
            'subscriptionVerifiedPlan','subscriptionVerifiedCurrency','subscriptionVerifiedAmount',
            'subscriptionRevokedPayments','subscriptionLastPaidAt','subscriptionLastEvent']))
          ) order by c.created_at desc)
        from public.clinics c left join auth.users u on u.id=c.owner_id and u.deleted_at is null
          left join (select clinic_id,max(last_seen_at) seen from public.daily_active_users group by clinic_id) a
            on a.clinic_id=c.id
      ),'[]'::jsonb),
      'days',(select jsonb_agg(jsonb_build_object('date',d.day,'total',coalesce(v.n,0)) order by d.day)
        from (select (now() at time zone 'Asia/Hebron')::date-i as day from generate_series(0,13) i) d
        left join (select (last_seen_at at time zone 'Asia/Hebron')::date as day,count(distinct clinic_id) n
          from public.daily_active_users where last_seen_at>=now()-interval '15 days' group by 1) v using(day)),
      'issues',coalesce((select jsonb_agg(to_jsonb(i) order by i.id desc) from
        (select id,at_time,clinic_id,stage,code from dentalcloud_private.checkout_issues
          order by id desc limit 100) i),'[]'::jsonb),
      'events',coalesce((select jsonb_agg(to_jsonb(e) order by e.id desc) from
        (select id,at_time,clinic_id,action,reason,previous_end,new_end from dentalcloud_private.console_events
          order by id desc limit 100) e),'[]'::jsonb)
    );
  end if;

  if p_action is null or p_action not in ('grant','extend','stop') or p_clinic is null
      or p_reason is null or length(btrim(p_reason)) not between 3 and 180
    then return '{"error":"invalid"}'; end if;
  select * into target from public.clinics where id=p_clinic for update;
  if not found or (target.data->>'subscriptionRevision') is distinct from p_revision
    then return '{"error":"changed"}'; end if;
  select lower(btrim(email)) into mail from auth.users
    where id=target.owner_id and email_confirmed_at is not null and deleted_at is null;
  perform 1 from public.subscription_trials where email=mail or clinic_id=p_clinic for update;
  if not (p_action=any(dentalcloud_private.console_actions(p_clinic,target.owner_id,target.data,mail,p_user)))
    then return '{"error":"protected"}'; end if;

  prev:=dentalcloud_private.safe_time(target.data->>'trialEndsAt');
  started:=case when p_action='grant' then now()
    else coalesce(dentalcloud_private.safe_time(target.data->>'trialStartedAt'),now()) end;
  ends:=case when p_action='stop' then now() else
    (((case when p_action='extend' then prev else now() end) at time zone 'Asia/Hebron')
      +interval '1 month') at time zone 'Asia/Hebron' end;
  insert into public.subscription_trials(email,user_id,clinic_id,status,trial_started_at,trial_ends_at)
    values(mail,target.owner_id,p_clinic,case when p_action='stop' then 'expired' else 'active' end,started,ends)
    on conflict(email) do update set status=excluded.status,trial_started_at=started,
      trial_ends_at=ends,updated_at=now()
    where subscription_trials.user_id=excluded.user_id and subscription_trials.clinic_id=excluded.clinic_id
      and subscription_trials.status not in ('paid','pending') and subscription_trials.paypal_subscription_id is null;
  if not found then return '{"error":"changed"}'; end if;
  new_data:=target.data || jsonb_build_object('tier','pro','paid',false,'manualTrialPaywall',true,
    'trialStartedAt',started,'trialUsedAt',coalesce(dentalcloud_private.safe_time(target.data->>'trialUsedAt'),started),
    'trialEndsAt',ends,'subscriptionRevision',gen_random_uuid()::text);
  update public.clinics set data=new_data where id=p_clinic;
  insert into dentalcloud_private.console_events(actor,clinic_id,action,reason,previous_end,new_end)
    values(p_user,p_clinic,p_action,btrim(p_reason),prev,ends);
  return jsonb_build_object('ok',true,'ends',ends);
end $$;
revoke all on function public.owner_console(uuid,uuid,text,text,text,uuid,text,text) from public, anon, authenticated;
grant execute on function public.owner_console(uuid,uuid,text,text,text,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
