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
-- that is no account deletes nothing. Deleting an account that is already
-- gone succeeds, so the Cloud can retry.

create function public.delete_account(target text) returns void
language sql security definer set search_path = '' as $$
  delete from auth.users where id::text = target;
$$;

revoke execute on function public.delete_account(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_account(text) to zwiim_cloud;
