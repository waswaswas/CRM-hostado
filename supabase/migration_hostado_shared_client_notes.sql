-- Hostado client notes are visible to the team with Clients access.
-- Apply after migration_hostado_client_privacy.sql. Keep the author trigger,
-- personal reminders and user_quick_notes unchanged.
begin;
set local lock_timeout = '5s';

do $sharing$
declare
  org uuid;
  team text;
  own_note text;
begin
  select id into strict org from public.organizations
    where slug = 'hostado' and is_active;

  if not exists (
    select from pg_policies
    where schemaname = 'public' and tablename = 'client_notes'
      and policyname = 'hostado_private_item' and permissive = 'RESTRICTIVE'
      and cmd = 'ALL' and strpos(qual, org::text) > 0
  ) then
    raise exception 'Unexpected client note policy. Check the organization and previous migration.';
  end if;

  -- Bind to the same organization ID as the existing policy. A revoked
  -- membership must fail even if an old feature grant still exists.
  team := format($rule$
    organization_id <> %1$L::uuid or (
      exists (
        select from public.organization_members m
        where m.organization_id = %1$L::uuid and m.is_active
          and m.user_id = (select auth.uid())
          and (m.role in ('owner', 'admin') or exists (
            select from public.organization_permissions p
            where p.organization_id = m.organization_id and p.user_id = m.user_id
              and p.feature = 'clients' and p.has_access
          ))
      )
      and exists (
        select from public.clients c where c.id = client_notes.client_id
          and c.organization_id = %1$L::uuid and c.is_deleted = false
      )
    )
  $rule$, org);
  own_note := format('organization_id <> %L::uuid or author_id = (select auth.uid())', org);

  -- Sharing is read access. Retain the author restriction on every write.
  execute format('alter policy hostado_private_item on public.client_notes
    using (%1$s) with check ((%1$s) and (%2$s))', team, own_note);
  alter policy hostado_private_item on public.client_notes rename to hostado_client_note_access;
  execute format('create policy hostado_note_author_update on public.client_notes
    as restrictive for update using (%s) with check (%s)', own_note, own_note);
  execute format('create policy hostado_note_author_delete on public.client_notes
    as restrictive for delete using (%s)', own_note);
end
$sharing$;

commit;
