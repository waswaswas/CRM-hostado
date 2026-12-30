-- Run after migration_outreach_contacts.sql. All existing contacts keep their market.
begin;
set local lock_timeout='5s';

alter table public.ticket_leads add column outreach_language text check (outreach_language in ('BG','INT'));

-- Private drafts. The slot constraint enforces the limit even for concurrent inserts.
create table public.outreach_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  slot smallint not null check (slot between 1 and 5),
  name text not null check (length(btrim(name)) between 1 and 80 and name !~ '[[:cntrl:]]'),
  language text not null check (language in ('BG','INT')),
  subject text not null check (length(btrim(subject)) between 1 and 180 and subject !~ '[[:cntrl:]]'),
  body text not null check (length(btrim(body)) between 1 and 20000),
  revision integer not null default 1,
  unique (organization_id,owner_id,slot)
);
create unique index outreach_template_names on public.outreach_templates(organization_id,owner_id,lower(btrim(name)));
-- As with ticket_leads, only server actions with a verified session can access rows.
alter table public.outreach_templates enable row level security;
revoke all on public.outreach_templates from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.outreach_templates to service_role;

create or replace function public.gms_lead_list(p_org uuid,p_actor uuid,p_query text,p_page integer,p_filter text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not public.gms_ticket_allowed(p_org,p_actor,'tickets') then raise exception 'lead_forbidden'; end if;
  with contacts as (
    select l.id,l.updated_at,l.removed_at,t.id ticket_id,t.status ticket_status,l.email,coalesce(t.client_id,l.converted_client_id) client_id,
      exists(select from public.clients c where c.organization_id=p_org and not c.is_deleted and l.email<>'' and lower(btrim(c.email))=l.email) known,
      exists(select from public.ticket_opt_outs o where o.organization_id=p_org and o.address=l.email) blocked
    from public.ticket_leads l
    left join public.tickets t on t.organization_id=p_org and t.raw_id=l.id
    where l.organization_id=p_org
      and (p_query='' or strpos(lower(concat_ws(' ',l.contact_name,l.filename,l.source,l.data->>'company_or_project',
        l.email,l.data->>'business_phone',l.data->>'source_platform',l.data->>'need',l.data->>'market',l.lead_id,
        l.data->>'notes',l.data->>'status',l.data->>'official_website')),lower(btrim(p_query)))>0)
  ), pool as materialized (
    select * from contacts
    where case p_filter
      when 'deleted' then removed_at is not null and client_id is null
      when 'clients' then client_id is not null
      else removed_at is null and client_id is null and case p_filter
        when 'email' then email<>''
        when 'missing' then email=''
        when 'open' then ticket_id is not null and ticket_status<>'closed'
        when 'new' then ticket_id is null
        when 'eligible' then ticket_id is null and not known and not blocked
        else true end
    end
  ), page as (
    select * from pool order by updated_at desc,id offset (greatest(p_page,0)*25) limit 25
  )
  select jsonb_build_object('total',(select count(*) from pool),'rows',coalesce(jsonb_agg(
    l.data || jsonb_build_object('id',l.id,'filename',l.filename,'sheet',l.sheet,'revision',l.revision,'ticket_id',p.ticket_id,
      'outreach_language',l.outreach_language,'client_id',p.client_id,'contact_name',l.contact_name,'source',l.source,
      'blocked',p.blocked,'known',p.known,'removed',p.removed_at is not null)
    order by p.updated_at desc,p.id),'[]'::jsonb)) into result
    from page p join public.ticket_leads l on l.id=p.id and l.organization_id=p_org;
  return result;
end $$;

create or replace function public.gms_lead_start(p_org uuid,p_actor uuid,p_lead uuid,p_revision integer,p_subject text,p_service text,p_email text)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare l public.ticket_leads%rowtype; tid uuid;
begin
  if not public.gms_ticket_allowed(p_org,p_actor,'tickets') then raise exception 'lead_forbidden'; end if;
  select * into l from public.ticket_leads where id=p_lead and organization_id=p_org for update;
  if not found or l.removed_at is not null or l.converted_client_id is not null then raise exception 'lead_missing'; end if;
  select id into tid from public.tickets where organization_id=p_org and raw_id=l.id;
  if found then return tid; end if;
  if l.revision is distinct from p_revision or (l.email<>'' and l.email is distinct from p_email)
    then raise exception 'lead_missing'; end if;
  if coalesce(p_email,'')='' then raise exception 'ticket_recipient'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text||p_email,0));
  if exists(select from public.clients where organization_id=p_org and not is_deleted and lower(btrim(email))=p_email)
    then raise exception 'lead_in_clients'; end if;
  if exists(select from public.ticket_opt_outs where organization_id=p_org and address=p_email)
    then raise exception 'lead_blocked'; end if;
  if exists(select from public.tickets t left join public.ticket_leads r on t.raw_id=r.id and r.organization_id=p_org
    left join public.clients c on t.client_id=c.id and c.organization_id=p_org and not c.is_deleted where t.organization_id=p_org and t.status<>'closed'
    and (case when t.client_id is null then r.email else lower(btrim(c.email)) end)=p_email)
    then raise exception 'lead_active'; end if;
  update public.ticket_leads set revision=revision+1,updated_at=now(),
    data=jsonb_set(data,'{business_email}',to_jsonb(p_email)) where id=l.id and organization_id=p_org;
  insert into public.tickets(organization_id,raw_id,created_by,assigned_to,subject,service)
    values(p_org,l.id,p_actor,p_actor,btrim(p_subject),btrim(p_service)) returning id into tid;
  insert into public.ticket_events(organization_id,ticket_id,actor_id,kind,body)
    values(p_org,tid,p_actor,'create','Outreach ticket opened · '||l.source);
  return tid;
end $$;

create or replace function public.gms_raw_manage(p_org uuid,p_actor uuid,p_lead uuid,p_revision integer,p_cmd jsonb)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  op text:=p_cmd->>'kind';
  l public.ticket_leads%rowtype;
  t public.tickets%rowtype;
  addr text:=lower(btrim(coalesce(p_cmd->>'email','')));
  person text:=btrim(coalesce(p_cmd->>'name',''));
  company text:=btrim(coalesce(p_cmd->>'company',''));
  fields jsonb;
  cid uuid;
  matched uuid[];
begin
  if not public.gms_ticket_allowed(p_org,p_actor,'tickets') then raise exception 'lead_forbidden'; end if;
  if op is null or op not in ('add','edit','delete','restore','promote','language') then raise exception 'lead_invalid'; end if;
  if op='promote' and not public.gms_ticket_allowed(p_org,p_actor,'clients') then raise exception 'ticket_forbidden'; end if;

  if op<>'add' then
    -- Lock in the same order as gms_outreach_change. A concurrent start bumps the lead revision.
    select * into t from public.tickets where organization_id=p_org and raw_id=p_lead for update;
    select * into l from public.ticket_leads where organization_id=p_org and id=p_lead for update;
    if not found or l.revision is distinct from p_revision or l.converted_client_id is not null
       or t.client_id is not null or (op='restore') is distinct from (l.removed_at is not null)
      then raise exception 'lead_missing'; end if;
    if op='language' then
      if coalesce(p_cmd->>'language','') not in ('BG','INT') then raise exception 'lead_invalid'; end if;
      update public.ticket_leads set outreach_language=p_cmd->>'language',revision=revision+1,updated_at=now()
        where id=l.id and organization_id=p_org;
      return l.id;
    end if;
    if op in ('delete','restore') then
      update public.ticket_leads set removed_at=case when op='delete' then now() end,
        revision=revision+1,updated_at=now() where id=l.id and organization_id=p_org;
      return l.id;
    end if;
  end if;

  if op='promote' then
    addr:=l.email;
    if addr='' or addr is distinct from p_cmd->>'email' then raise exception 'ticket_recipient'; end if;
    if t.id is not null then
      perform public.gms_outreach_change(p_org,p_actor,t.id,t.revision,
        jsonb_build_object('kind','promote','address',addr,'outreach',true));
      select client_id into strict cid from public.tickets where id=t.id and organization_id=p_org;
      if cid is null then raise exception 'lead_conflict'; end if;
      return cid;
    end if;
    perform pg_advisory_xact_lock(hashtextextended(p_org::text||addr,0));
    if exists(select from public.ticket_opt_outs where organization_id=p_org and address=addr)
      then raise exception 'lead_blocked'; end if;
    select array_agg(id) into matched
      from (select id from public.clients where organization_id=p_org and not is_deleted and lower(btrim(email))=addr for update) existing;
    if cardinality(matched)>1 then raise exception 'lead_conflict'; end if;
    cid:=matched[1];
    if cid is null then
      insert into public.clients(organization_id,owner_id,name,email,company,phone,client_type,status,source)
      values(p_org,p_actor,coalesce(nullif(l.contact_name,''),nullif(l.data->>'company_or_project',''),addr),
        addr,nullif(nullif(l.data->>'company_or_project',''),addr),nullif(l.data->>'business_phone',''),'presales',
        'contacted',l.source) returning id into cid;
    end if;
    update public.ticket_leads set converted_client_id=cid,revision=revision+1,updated_at=now()
      where id=l.id and organization_id=p_org;
    return cid;
  end if;

  if length(person)>160 or length(company)>500 or length(addr)>254 or
     (person='' and company='' and addr='') then raise exception 'lead_invalid'; end if;
  if t.id is not null and addr<>l.email then raise exception 'lead_locked'; end if;
  if op='edit' and addr<>l.email and exists(select from public.ticket_opt_outs where organization_id=p_org and address=l.email)
    then raise exception 'lead_locked'; end if;
  if addr<>'' and (op='add' or addr<>l.email) then
    perform pg_advisory_xact_lock(hashtextextended(p_org::text||addr,0));
    if exists(select from public.ticket_opt_outs where organization_id=p_org and address=addr)
      then raise exception 'lead_blocked'; end if;
    if exists(select from public.clients where organization_id=p_org and not is_deleted and lower(btrim(email))=addr)
      then raise exception 'lead_in_clients'; end if;
    -- A previous conversion may still point to a deleted client. Keep its history.
    if exists(select from public.ticket_leads r
      left join public.tickets hist on hist.organization_id=p_org and hist.raw_id=r.id
      where r.organization_id=p_org and r.email=addr and r.removed_at is null
        and not exists(select from public.clients old_client where old_client.organization_id=p_org
          and old_client.id=coalesce(hist.client_id,r.converted_client_id) and old_client.is_deleted))
      then raise exception 'lead_duplicate'; end if;
  end if;
  fields:=jsonb_build_object('business_email',addr,'business_phone',btrim(coalesce(p_cmd->>'phone','')),
    'company_or_project',company,'official_website',coalesce(p_cmd->>'website',''),
    'need',coalesce(p_cmd->>'need',''),'notes',coalesce(p_cmd->>'notes',''));
  if op='add' then
    insert into public.ticket_leads(organization_id,created_by,source,contact_name,data)
    values(p_org,p_actor,'Manual',person,fields||jsonb_build_object('lead_id',gen_random_uuid(),'source_platform','Manual',
      'status','MANUAL','reported_date_sofia',to_char(now() at time zone 'Europe/Sofia','YYYY-MM-DD')))
    returning id into cid;
    return cid;
  end if;
  update public.ticket_leads set contact_name=person,data=data||fields,revision=revision+1,
    updated_at=now(),edited_at=now() where id=l.id and organization_id=p_org;
  return l.id;
end $$;

create or replace function public.gms_outreach_change(p_org uuid,p_actor uuid,p_ticket uuid,p_version int,p_cmd jsonb)
returns uuid language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  action_name text := p_cmd->>'kind';
  t public.tickets%rowtype;
  c public.clients%rowtype;
  mail public.emails%rowtype;
  assignee uuid := nullif(p_cmd->>'assigned','')::uuid;
  lead public.ticket_leads%rowtype;
  matched uuid[];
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
    if contact is null and p_cmd->>'outreach' is distinct from 'true' then raise exception 'ticket_forbidden'; end if;
    if contact is null then
      addr:=lower(btrim(p_cmd->>'email'));
      if coalesce(addr,'')='' then raise exception 'ticket_recipient'; end if;
      perform pg_advisory_xact_lock(hashtextextended(p_org::text||addr,0));
      if exists(select from public.clients where organization_id=p_org and not is_deleted and lower(btrim(email))=addr)
        or exists(select from public.ticket_leads where organization_id=p_org and email=addr)
        then raise exception 'ticket_duplicate_client'; end if;
      insert into public.ticket_leads(organization_id,created_by,source,contact_name,data)
        values(p_org,p_actor,'Manual',coalesce(btrim(p_cmd->>'name'),''),
          jsonb_build_object('lead_id',gen_random_uuid(),'business_email',addr,
            'company_or_project',coalesce(nullif(btrim(p_cmd->>'company'),''),nullif(btrim(p_cmd->>'name'),''),addr),
            'business_phone','','source_platform','Manual','status','MANUAL','need',p_cmd->>'subject',
            'reported_date_sofia',to_char(now() at time zone 'Europe/Sofia','YYYY-MM-DD')))
        returning * into lead;
      t.id:=public.gms_lead_start(p_org,p_actor,lead.id,lead.revision,p_cmd->>'subject',p_cmd->>'service',addr);
      update public.tickets set assigned_to=assignee where id=t.id and organization_id=p_org;
      return t.id;
    end if;
    if not public.gms_ticket_allowed(p_org,p_actor,'clients') then raise exception 'ticket_forbidden'; end if;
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
    if t.client_id is null then
      if p_cmd->>'outreach' is distinct from 'true' then raise exception 'ticket_forbidden'; end if;
      select * into lead from public.ticket_leads where id=t.raw_id and organization_id=p_org for update;
      if not found then raise exception 'ticket_client'; end if;
      addr:=lead.email;
      if action_name in ('offer','link') then raise exception 'ticket_client'; end if;
    else
      select * into c from public.clients where id=t.client_id and organization_id=p_org and not is_deleted;
      if not found then raise exception 'ticket_client'; end if;
      addr:=lower(btrim(c.email));
    end if;
    if t.status='closed' and action_name not in ('status','block','restore','promote') then raise exception 'ticket_closed'; end if;
    case action_name
      when 'promote' then
        if not public.gms_ticket_allowed(p_org,p_actor,'clients') then raise exception 'ticket_forbidden'; end if;
        if t.client_id is not null or addr is distinct from p_cmd->>'address' or coalesce(addr,'')=''
          then raise exception 'ticket_recipient'; end if;
        perform pg_advisory_xact_lock(hashtextextended(p_org::text||addr,0));
        if exists(select from public.ticket_opt_outs where organization_id=p_org and address=addr)
          then raise exception 'ticket_blocked'; end if;
        select array_agg(id) into matched
          from (select id from public.clients where organization_id=p_org and not is_deleted and lower(btrim(email))=addr for update) existing;
        if cardinality(matched)>1 then raise exception 'ticket_ambiguous'; end if;
        contact:=matched[1];
        if contact is null then
          insert into public.clients(organization_id,owner_id,name,email,company,phone,client_type,status,source)
            values(p_org,p_actor,coalesce(nullif(lead.contact_name,''),nullif(lead.data->>'company_or_project',''),addr),
              addr,nullif(lead.data->>'company_or_project',addr),nullif(lead.data->>'business_phone',''),'presales',
              'contacted',lead.source) returning id into contact;
          msg:='Added to Clients as Presales';
        else
          msg:='Linked existing client without changing type';
        end if;
        update public.tickets set client_id=contact,raw_reminder=null where id=t.id and organization_id=p_org;
        update public.emails m set client_id=contact from public.ticket_events e
          where e.organization_id=p_org and e.ticket_id=t.id and m.id=e.email_id and m.organization_id=p_org
          and m.client_id is null and m.metadata->>'gms_ticket'=t.id::text;
        insert into public.interactions(organization_id,client_id,type,direction,date,subject,notes,email_id)
          select p_org,contact,'email','outbound',e.created_at,m.subject,m.body_text,m.id
          from public.ticket_events e join public.emails m on m.id=e.email_id and m.organization_id=p_org
          where e.ticket_id=t.id and e.organization_id=p_org and e.kind='sent' and m.client_id=contact;
        insert into public.interactions(organization_id,client_id,type,direction,date,subject,notes)
          select p_org,contact,'call','outbound',created_at,t.subject,body from public.ticket_events
          where ticket_id=t.id and organization_id=p_org and kind='call';
        if t.raw_reminder is not null then
          insert into public.reminders(organization_id,client_id,ticket_id,due_at,title)
            values(p_org,contact,t.id,(t.raw_reminder->>'due_at')::timestamptz,t.raw_reminder->>'title');
        end if;
      when 'status' then
        t.status := p_cmd->>'status';
        t.outcome := case when t.status='closed' then p_cmd->>'outcome' else null end;
        if t.status='closed' then
          update public.tickets set raw_reminder=null where id=t.id;
          update public.reminders set done=true where ticket_id=t.id and organization_id=p_org and not done;
        end if;
        msg := t.status || coalesce(' · '||t.outcome,'');
      when 'assign' then
        t.assigned_to := assignee;
        msg := assignee::text;
      when 'note','incoming','call' then
        if length(msg) not between 1 and 20000 then raise exception 'ticket_body'; end if;
        if action_name='incoming' then t.status := 'action'; end if;
        if action_name='call' and t.client_id is not null then
          insert into public.interactions(organization_id,client_id,type,direction,date,subject,notes)
            values(p_org,c.id,'call','outbound',now(),t.subject,msg);
        end if;
      when 'remind' then
        update public.tickets set raw_reminder=null where id=t.id;
        update public.reminders set done=true where ticket_id=t.id and organization_id=p_org and not done;
        if p_cmd->>'due' is not null then
          if exists(select from public.ticket_opt_outs where organization_id=p_org and address=addr) then raise exception 'ticket_blocked'; end if;
          if (p_cmd->>'due')::timestamptz <= now() then raise exception 'ticket_date'; end if;
          if t.client_id is null then
            update public.tickets set raw_reminder=jsonb_build_object('title',btrim(p_cmd->>'title'),'due_at',p_cmd->>'due') where id=t.id;
          else
            insert into public.reminders(organization_id,client_id,ticket_id,due_at,title)
              values(p_org,c.id,t.id,(p_cmd->>'due')::timestamptz,btrim(p_cmd->>'title'));
          end if;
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
          update public.tickets k set raw_reminder=null from public.ticket_leads l
            where k.raw_id=l.id and k.client_id is null and k.organization_id=p_org and l.organization_id=p_org
              and l.email=addr and k.raw_reminder is not null;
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

notify pgrst, 'reload schema';
commit;
