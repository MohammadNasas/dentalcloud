-- Extend the existing patient save whitelist without replacing other deployed fixes.
begin;
do $migration$
declare definition text; old_keys text := $needle$'importedHistory','openingBalance'$needle$;
begin
  definition := pg_get_functiondef('public.clinic_profile_save(text,jsonb)'::regprocedure);
  if position('administrationDiscount' in definition) = 0 then
    if position(old_keys in definition) = 0 then
      raise exception 'Unexpected clinic_profile_save version; review before migrating';
    end if;
    execute replace(definition, old_keys, old_keys || $added$,'administrationDiscount'$added$);
  end if;
end $migration$;
notify pgrst,'reload schema';
commit;
