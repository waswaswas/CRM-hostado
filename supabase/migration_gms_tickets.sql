-- Hostado GMS, existing multi-organization schema. Run once before enabling the UI.
begin;
set local lock_timeout = '5s';

-- Extend an existing single-column feature check without removing custom permissions.
do $$
declare rule record;
begin
  for rule in
    select c.conname, pg_get_expr(c.conbin,c.conrelid) as expr
    from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attname='feature'
    where c.conrelid='public.organization_permissions'::regclass
      and c.contype='c' and c.conkey=array[a.attnum] and pg_get_expr(c.conbin,c.conrelid) like '%clients%'
  loop
    if position('tickets' in rule.expr)=0 then
      execute format('alter table public.organization_permissions drop constraint %I', rule.conname);
      execute format('alter table public.organization_permissions add constraint %I check ((%s) or feature = %L)',
        rule.conname, rule.expr, 'tickets');
    end if;
  end loop;
end $$;

create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  organization_id uuid not null references public.organizations on delete cascade,
  client_id uuid not null references public.clients on delete cascade,
  created_by uuid references auth.users on delete set null,
  assigned_to uuid references auth.users on delete set null,
  subject text not null check(length(btrim(subject)) between 1 and 180),
  service text not null check(length(btrim(service)) between 1 and 90),
  status text not null default 'new' check(status in ('new','waiting','action','closed')),
  outcome text check(outcome in ('Accepted','Declined','No response','Other')),
  offer_id uuid references public.offers on delete set null,
  pending_email_id uuid,
  revision integer not null default 1,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check ((status='closed') = (outcome is not null)),
  unique (organization_id,id),
  unique (organization_id,client_id,id)
);
create index tickets_activity on public.tickets(organization_id,updated_at desc,id);
create index tickets_contact on public.tickets(organization_id,client_id);
create index ticket_contact_address on public.clients(organization_id,lower(btrim(email))) where is_deleted=false;
create table public.ticket_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null, ticket_id uuid not null,
  foreign key (organization_id,ticket_id) references public.tickets(organization_id,id) on delete cascade,
  actor_id uuid references auth.users on delete set null,
  kind text not null, body text not null default '',
  email_id uuid unique references public.emails on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create index ticket_events_timeline on public.ticket_events(ticket_id,created_at);
create table public.ticket_opt_outs (
  organization_id uuid not null references public.organizations on delete cascade,
  address text not null check(address = lower(btrim(address)) and address <> ''),
  actor_id uuid references auth.users on delete set null,
  created_at timestamptz not null default now(), primary key (organization_id,address)
);
alter table public.reminders add column ticket_id uuid,
  add constraint ticket_reminder_contact check (ticket_id is null or (organization_id is not null and client_id is not null)),
  add constraint reminders_ticket_id_fkey foreign key (organization_id,client_id,ticket_id)
    references public.tickets(organization_id,client_id,id) on delete cascade;
create unique index ticket_next_reminder on public.reminders(ticket_id) where ticket_id is not null and not done;
-- Only server-side service role calls are allowed. No direct writes via the public client.
alter table public.tickets enable row level security;
alter table public.ticket_events enable row level security;
alter table public.ticket_opt_outs enable row level security;
revoke all on public.tickets,public.ticket_events,public.ticket_opt_outs from public,anon,authenticated;
grant select,insert,update,delete on public.tickets,public.ticket_events,public.ticket_opt_outs to service_role;
grant usage,select on sequence public.tickets_number_seq to service_role;

create function public.gms_ticket_allowed(org uuid, actor uuid, permission text)
returns boolean language sql stable security invoker set search_path = pg_catalog, public as $$
 select exists(
   select 1 from public.organization_members m join public.organizations o on o.id=m.organization_id
   where m.organization_id=org and m.user_id=actor and m.is_active and o.is_active
   and (m.role in ('owner','admin') or exists (
     select 1 from public.organization_permissions p where p.organization_id=org and p.user_id=actor
       and p.feature=permission and p.has_access
   ))
 )
$$;
revoke execute on function public.gms_ticket_allowed(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.gms_ticket_allowed(uuid,uuid,text) to service_role;

-- Existing reminder permissions remain necessary. Ticket reminders also require ticket access.
create function public.gms_visible_ticket_reminder(p_org uuid)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
 select public.gms_ticket_allowed(p_org, auth.uid(), 'tickets')
$$;
revoke execute on function public.gms_visible_ticket_reminder(uuid) from public,anon;
grant execute on function public.gms_visible_ticket_reminder(uuid) to authenticated;
create policy ticket_reminder_read on public.reminders as restrictive for select to authenticated
  using (ticket_id is null or public.gms_visible_ticket_reminder(organization_id));
create policy ticket_reminder_insert on public.reminders as restrictive for insert to authenticated
  with check (ticket_id is null);
create policy ticket_reminder_change on public.reminders as restrictive for update to authenticated
  using (ticket_id is null or public.gms_visible_ticket_reminder(organization_id))
  with check (ticket_id is null or public.gms_visible_ticket_reminder(organization_id));
create policy ticket_reminder_delete on public.reminders as restrictive for delete to authenticated
  using (ticket_id is null or public.gms_visible_ticket_reminder(organization_id));

-- Serialize edits, record history and update linked GMS records in the same transaction.
create function public.gms_ticket_change(p_org uuid,p_actor uuid,p_ticket uuid,p_version int,p_cmd jsonb)
returns uuid language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  action_name text := p_cmd->>'kind';
  t public.tickets%rowtype;
  c public.clients%rowtype;
  mail public.emails%rowtype;
  assignee uuid := nullif(p_cmd->>'assigned','')::uuid;
  contact uuid := nullif(p_cmd->>'clientId','')::uuid;
  msg text := coalesce(btrim(p_cmd->>'body'),'');
  addr text;
  ref_id uuid := nullif(p_cmd->>'ref','')::uuid;
  event_mail uuid;
  active_offer boolean;
begin
  if not public.gms_ticket_allowed(p_org,p_actor,'tickets') then raise exception 'ticket_forbidden'; end if;
  if action_name in ('assign','create') and not public.gms_ticket_allowed(p_org,assignee,'tickets') then
    raise exception 'ticket_assignee';
  end if;
  if action_name='create' then
    if not public.gms_ticket_allowed(p_org,p_actor,'clients') then raise exception 'ticket_forbidden'; end if;
    if contact is null then
      addr := lower(btrim(p_cmd->>'email'));
      if addr is null or addr='' then raise exception 'ticket_recipient'; end if;
      perform pg_advisory_xact_lock(hashtextextended(p_org::text||addr,0));
      if exists(select from public.clients where organization_id=p_org and lower(btrim(email))=addr and not is_deleted)
        then raise exception 'ticket_duplicate_client'; end if;
      insert into public.clients(organization_id,owner_id,name,email,company,client_type,status,source)
        values(p_org,p_actor,coalesce(nullif(btrim(p_cmd->>'name'),''),addr),addr,
               nullif(btrim(p_cmd->>'company'),''),'presales','contacted','Email') returning id into contact;
    end if;
    select * into c from public.clients where id=contact and organization_id=p_org and not is_deleted for update;
    if not found then raise exception 'ticket_client'; end if;
    if (p_cmd->>'allowSimilar') is distinct from 'true' and exists(
      select from public.tickets where client_id=contact and organization_id=p_org and status <> 'closed'
      and lower(service)=lower(btrim(p_cmd->>'service'))
    ) then raise exception 'ticket_similar'; end if;
    insert into public.tickets(organization_id,client_id,created_by,assigned_to,subject,service)
      values(p_org,contact,p_actor,assignee,btrim(p_cmd->>'subject'),btrim(p_cmd->>'service')) returning * into t;
    msg := 'Ticket opened';
  else
    select * into t from public.tickets where organization_id=p_org and id=p_ticket for update;
    if not found then raise exception 'ticket_missing'; end if;
    if t.revision is distinct from p_version then raise exception 'ticket_changed'; end if;
    if t.pending_email_id is not null then raise exception 'ticket_pending'; end if;
    select * into c from public.clients where organization_id=p_org and id=t.client_id and not is_deleted;
    if not found then raise exception 'ticket_client'; end if;
    addr := lower(btrim(c.email));
    if t.status='closed' and action_name not in ('status','block','restore') then raise exception 'ticket_closed'; end if;
    case action_name
      when 'status' then
        t.status := p_cmd->>'status';
        t.outcome := case when t.status='closed' then p_cmd->>'outcome' else null end;
        if t.status='closed' then
          update public.reminders set done=true where ticket_id=t.id and organization_id=p_org and not done;
        end if;
        msg := t.status || coalesce(' · '||t.outcome,'');
      when 'assign' then
        t.assigned_to := assignee;
        msg := assignee::text;
      when 'note','incoming','call' then
        if length(msg) not between 1 and 20000 then raise exception 'ticket_body'; end if;
        if action_name='incoming' then t.status := 'action'; end if;
        if action_name='call' then
          insert into public.interactions(organization_id,client_id,type,direction,date,subject,notes)
            values(p_org,c.id,'call','outbound',now(),t.subject,msg);
        end if;
      when 'remind' then
        update public.reminders set done=true where ticket_id=t.id and organization_id=p_org and not done;
        if p_cmd->>'due' is not null then
          if exists(select from public.ticket_opt_outs where organization_id=p_org and address=addr) then raise exception 'ticket_blocked'; end if;
          if (p_cmd->>'due')::timestamptz <= now() then raise exception 'ticket_date'; end if;
          insert into public.reminders(organization_id,client_id,ticket_id,due_at,title)
          values(p_org,c.id,t.id,(p_cmd->>'due')::timestamptz,btrim(p_cmd->>'title'));
          msg := btrim(p_cmd->>'title')||' · '||to_char((p_cmd->>'due')::timestamptz at time zone 'Europe/Sofia','DD.MM.YYYY HH24:MI');
        else msg := 'Follow-up completed';
        end if;
      when 'offer' then
        if not public.gms_ticket_allowed(p_org,p_actor,'offers') then raise exception 'ticket_forbidden'; end if;
        msg := 'Offer unlinked';
        if ref_id is not null then
          select title into msg from public.offers where id=ref_id and client_id=c.id and organization_id=p_org;
          if not found then raise exception 'ticket_offer'; end if;
        end if;
        t.offer_id := ref_id;
      when 'link' then
        if not public.gms_ticket_allowed(p_org,p_actor,'email') then raise exception 'ticket_forbidden'; end if;
        select * into mail from public.emails where id=ref_id and owner_id=p_actor and client_id=c.id
          and organization_id=p_org and not is_deleted and status='sent' and addr <> ''
          and ((direction='inbound' and lower(btrim(from_email))=addr)
            or (direction='outbound' and lower(btrim(to_email))=addr)) for update;
        if not found or exists(select from public.ticket_events where email_id=ref_id) then raise exception 'ticket_link'; end if;
        event_mail := mail.id;
        msg := 'Email shared with ticket team';
        if mail.direction='inbound' then t.status := 'action'; else t.status := 'waiting'; end if;
      when 'block','restore' then
        if addr is null or addr='' or addr is distinct from lower(btrim(p_cmd->>'address')) then raise exception 'ticket_recipient'; end if;
        if action_name='block' then
          insert into public.ticket_opt_outs(organization_id,address,actor_id) values(p_org,addr,p_actor) on conflict do nothing;
          update public.offer_email_enrollments s set status='stopped',next_send_at=null,updated_at=now()
            from public.offers o where o.id=s.offer_id and o.organization_id=p_org and s.organization_id=p_org
            and s.status='active' and lower(btrim(o.metadata#>>'{recipient_snapshot,email}'))=addr;
          update public.emails set status='failed',scheduled_at=null,error_message='Recipient opted out'
            where organization_id=p_org and status='scheduled' and lower(btrim(to_email))=addr;
          update public.reminders r set done=true from public.tickets k join public.clients x on x.id=k.client_id
            where r.ticket_id=k.id and r.organization_id=p_org and k.organization_id=p_org and x.organization_id=p_org
              and lower(btrim(x.email))=addr and not r.done;
        else
          if not exists(select from public.organization_members where organization_id=p_org and user_id=p_actor
             and is_active and role in ('owner','admin')) then raise exception 'ticket_forbidden'; end if;
          delete from public.ticket_opt_outs where organization_id=p_org and address=addr;
        end if;
        msg := addr;
      when 'send' then
        if not public.gms_ticket_allowed(p_org,p_actor,'email') then raise exception 'ticket_forbidden'; end if;
        if addr is null or addr='' or addr is distinct from lower(btrim(p_cmd->>'address')) then raise exception 'ticket_recipient'; end if;
        if exists(select from public.ticket_opt_outs where organization_id=p_org and address=addr) then raise exception 'ticket_blocked'; end if;
        select exists(select from public.offer_email_enrollments where organization_id=p_org and offer_id=t.offer_id and status='active') into active_offer;
        if active_offer then raise exception 'ticket_sequence'; end if;
        t.pending_email_id := (p_cmd->>'key')::uuid;
        insert into public.emails(id,organization_id,owner_id,client_id,subject,body_text,body_html,
          from_email,from_name,to_email,status,folder,direction,metadata)
        values(t.pending_email_id,p_org,p_actor,c.id,btrim(p_cmd->>'subject'),msg,p_cmd->>'html',
          p_cmd->>'sender',p_cmd->>'senderName',addr,'sending','draft','outbound',jsonb_build_object('gms_ticket',t.id));
      else raise exception 'ticket_unknown';
    end case;
    if t.status in ('action','closed') and t.offer_id is not null and action_name in ('incoming','link','status') then
      update public.offer_email_enrollments set status='stopped',next_send_at=null,updated_at=now()
        where organization_id=p_org and offer_id=t.offer_id and client_id=c.id and status='active';
    end if;
    update public.tickets set status=t.status,outcome=t.outcome,assigned_to=t.assigned_to,offer_id=t.offer_id,
      revision=revision+1,updated_at=now(),pending_email_id=t.pending_email_id where id=t.id;
  end if;
  if action_name <> 'send' then
    insert into public.ticket_events(organization_id,ticket_id,actor_id,kind,body,email_id)
      values(p_org,t.id,p_actor,action_name,msg,event_mail);
  end if;
  return t.id;
end $$;
revoke execute on function public.gms_ticket_change(uuid,uuid,uuid,int,jsonb) from public,anon,authenticated;
grant execute on function public.gms_ticket_change(uuid,uuid,uuid,int,jsonb) to service_role;

-- Called after SMTP. A lost acknowledgement must never result in an automatic second send.
create function public.gms_ticket_finish(p_org uuid,p_ticket uuid,p_mail uuid,p_ok boolean,p_provider text)
returns void language plpgsql security invoker set search_path = pg_catalog, public as $$
declare t public.tickets%rowtype; m public.emails%rowtype;
begin
  select * into t from public.tickets where id=p_ticket and organization_id=p_org and pending_email_id=p_mail for update;
  if not found then raise exception 'ticket_pending'; end if;
  select * into m from public.emails where id=p_mail and organization_id=p_org and client_id=t.client_id and status='sending' for update;
  if not found then raise exception 'ticket_pending'; end if;
  update public.emails set status=case when p_ok then 'sent' else 'failed' end,
    folder=case when p_ok then 'sent' else 'draft' end, sent_at=case when p_ok then now() end,
    provider_message_id=p_provider, error_message=case when not p_ok then 'SMTP send failed' end
    where id=p_mail;
  update public.tickets set pending_email_id=null,revision=revision+1,updated_at=now(),
    status=case when p_ok then 'waiting' else status end where id=t.id;
  insert into public.ticket_events(organization_id,ticket_id,actor_id,kind,email_id,body)
    values(p_org,t.id,m.owner_id,case when p_ok then 'sent' else 'failed' end,p_mail,m.subject);
  if p_ok then
    insert into public.interactions(organization_id,client_id,type,direction,date,subject,notes,email_id)
      values(p_org,t.client_id,'email','outbound',now(),m.subject,m.body_text,p_mail);
  end if;
end $$;
revoke execute on function public.gms_ticket_finish(uuid,uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.gms_ticket_finish(uuid,uuid,uuid,boolean,text) to service_role;

create function public.gms_ticket_contacts(p_org uuid,p_actor uuid,p_query text)
returns table(id uuid,name text,company text,email text,phone text)
language sql stable security invoker set search_path = pg_catalog, public as $$
 select c.id,c.name::text,c.company::text,c.email::text,c.phone::text
 from public.clients c
 where c.organization_id=p_org and not c.is_deleted and public.gms_ticket_allowed(p_org,p_actor,'tickets')
   and public.gms_ticket_allowed(p_org,p_actor,'clients')
   and strpos(lower(concat_ws(' ',c.name,c.company,c.email,c.phone)),lower(btrim(p_query)))>0
 order by (lower(btrim(c.email))=lower(btrim(p_query))) desc nulls last,c.created_at desc,c.id limit 30
$$;
revoke execute on function public.gms_ticket_contacts(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.gms_ticket_contacts(uuid,uuid,text) to service_role;
commit;
