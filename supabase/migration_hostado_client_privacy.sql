-- Hostado client privacy. Existing ticket follow-ups stay in Outreach.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

alter table public.client_notes add column author_id uuid;
alter table public.reminders add column author_id uuid;
create index client_notes_by_author on public.client_notes(organization_id,author_id,client_id);
create index reminders_by_author on public.reminders(organization_id,author_id,done,due_at);

-- Stamp from the authenticated session even for older clients. Prevent moving
-- a private item to another account or changing the organization to bypass RLS.
create function public.gms_client_item_author() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if tg_op='UPDATE' then
    if old.organization_id is distinct from new.organization_id
       or old.author_id is distinct from new.author_id then
      raise exception 'An item cannot change organization or author';
    end if;
  elsif new.organization_id=tg_argv[0]::uuid then
    if tg_table_name='reminders' then
      if new.ticket_id is not null then
        new.author_id:=null;
        return new;
      end if;
    end if;
    new.author_id:=auth.uid();
    if new.author_id is null then raise exception 'Authenticated author required'; end if;
  else
    new.author_id:=null;
  end if;
  return new;
end $$;
revoke all on function public.gms_client_item_author() from public,anon,authenticated;

do $migration$
declare
  org uuid;
  owner_uid uuid;
  target text;
  rule text;
begin
  select id,owner_id into strict org,owner_uid from public.organizations
    where slug='hostado' and is_active;

  -- Client creation and old note creation were restricted to the client owner.
  update public.client_notes n set author_id=c.owner_id
    from public.clients c where n.organization_id=org
      and c.organization_id=org and c.id=n.client_id;

  -- Only use a unique creation notification, never a later completion/overdue notification.
  with creators as (
    select r.id, (array_agg(distinct n.owner_id))[1] as author_id
    from public.reminders r join public.notifications n
      on n.organization_id=r.organization_id and n.related_type='reminder' and n.related_id=r.id
    where r.organization_id=org and r.ticket_id is null and r.client_id is not null
      and n.type='reminder' and n.created_at between r.created_at and r.created_at+interval '60 seconds'
      and coalesce(n.metadata->>'is_completion','false')!='true'
      and coalesce(n.metadata->>'is_overdue','false')!='true'
    group by r.id having count(distinct n.owner_id)=1
  )
  update public.reminders r set author_id=cr.author_id from creators cr
    where r.organization_id=org and r.id=cr.id;

  -- Legacy reminders lacking creation events were routed to the owning client account.
  update public.reminders r set author_id=c.owner_id from public.clients c
    where r.organization_id=org and c.organization_id=org and c.id=r.client_id
      and r.ticket_id is null and r.author_id is null;

  -- Exact set of four archived unlinked reminders confirmed by the organization owner.
  -- Fail before writing anything permanently if the reviewed set has changed.
  if (select md5(string_agg(id::text,',' order by id)) from public.reminders
      where organization_id=org and client_id is null and ticket_id is null and done)
      is distinct from '4651bda5383950a1ddb8a6b0c53e89a2' then
    raise exception 'Review unlinked reminders before migration';
  end if;
  update public.reminders set author_id=owner_uid
    where organization_id=org and client_id is null and ticket_id is null and done;

  if exists(select from public.client_notes where organization_id=org and author_id is null)
     or exists(select from public.reminders where organization_id=org and ticket_id is null and author_id is null)
  then raise exception 'Unresolved private items'; end if;

  -- Bind the restriction to this organization's stable id. A missing membership
  -- must not look like a different organization to a caller with limited visibility.
  foreach target in array array['client_notes','reminders'] loop
    execute format('alter table public.%I enable row level security',target);
    execute format('create trigger gms_item_author before insert or update on public.%I
      for each row execute function public.gms_client_item_author(%L)',target,org);
    rule:=format('organization_id <> %L::uuid or (
      author_id=(select auth.uid())
      and exists (select from public.organization_members m where m.organization_id=%L::uuid
          and m.user_id=(select auth.uid()) and m.is_active)
      and (client_id is null or exists(select from public.clients c
          where c.id=%I.client_id and c.organization_id=%L::uuid))
      %s)',org,org,target,org,case when target='reminders' then 'and ticket_id is null' else '' end);
    execute format('create policy hostado_private_item on public.%I as restrictive for all
      to public using (%s) with check (%s)',target,rule,rule);
  end loop;
end
$migration$;

notify pgrst,'reload schema';
commit;
