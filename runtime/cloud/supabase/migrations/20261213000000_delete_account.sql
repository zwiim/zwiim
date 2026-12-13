-- Account deletion for the hosted Zwiim Cloud.
--
-- A signed-in person deletes their account from the app (DELETE /v1/account).
-- The Cloud first removes the account's hosts from its own registry, then
-- calls delete_account() logged in as the zwiim_cloud role. Deleting the
-- auth.users row also deletes, by cascade, the account's sessions, refresh
-- tokens and identities (Supabase's own tables), its account_plans row and
-- its relay_usage rows.
--
-- `target` is text because the Cloud also accepts non-Supabase tokens: an id
-- that is not a uuid, or no account, deletes nothing. It is matched as a
-- uuid so the lookup uses auth.users' primary key. Deleting an account that
-- is already gone succeeds, so the Cloud can retry.

create function public.delete_account(target text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if target !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return;
  end if;
  delete from auth.users where id = target::uuid;
end
$$;

revoke execute on function public.delete_account(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_account(text) to zwiim_cloud;
