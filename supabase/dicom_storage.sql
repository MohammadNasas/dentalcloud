-- Private storage for original DICOM chunks, manifests and frame previews.
-- Requires schema.sql and the current clinic-profile migrations.
begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('patient-dicom','patient-dicom',false,10485760,array['application/octet-stream','application/json','image/png'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

create or replace function dentalcloud_private.dicom_write_allowed(p_name text, p_delete boolean)
returns boolean language plpgsql volatile security definer set search_path='' as $$
declare preview_path text;
begin
  if p_name !~ '^[a-zA-Z0-9_-]+/[a-zA-Z0-9_-]+/dicom_[a-f0-9]{64}/[a-f0-9]{64}/(manifest\.json|[a-f0-9-]{44}/(chunk[0-9]+\.bin|frame[0-9]+\.png))$'
    or not dentalcloud_private.profile_media_write(p_name) then return false; end if;
  preview_path:=split_part(p_name,'/',1)||'/'||split_part(p_name,'/',2)||'/'||split_part(p_name,'/',3)||'.png';
  -- Same subscription and student image allowance as the paired preview.
  perform dentalcloud_private.check_image_write(preview_path,preview_path,p_delete);
  return true;
end $$;
revoke all on function dentalcloud_private.dicom_write_allowed(text,boolean) from public;
grant execute on function dentalcloud_private.dicom_write_allowed(text,boolean) to authenticated;

drop policy if exists patient_dicom_select on storage.objects;
create policy patient_dicom_select on storage.objects for select to authenticated
using(bucket_id='patient-dicom' and (storage.foldername(name))[1]=public.current_clinic_id()::text);
drop policy if exists patient_dicom_insert on storage.objects;
create policy patient_dicom_insert on storage.objects for insert to authenticated
with check(bucket_id='patient-dicom' and dentalcloud_private.dicom_write_allowed(name,false));
drop policy if exists patient_dicom_update on storage.objects;
create policy patient_dicom_update on storage.objects for update to authenticated
using(bucket_id='patient-dicom' and dentalcloud_private.dicom_write_allowed(name,false))
with check(bucket_id='patient-dicom' and dentalcloud_private.dicom_write_allowed(name,false));
drop policy if exists patient_dicom_delete on storage.objects;
create policy patient_dicom_delete on storage.objects for delete to authenticated
using(bucket_id='patient-dicom' and dentalcloud_private.dicom_write_allowed(name,true));
commit;
