-- Raw contacts in Outreach. Apply after migration_dotbot_leads.sql.
begin;
set local lock_timeout='5s';

-- Only direct conversions need a separate link. Existing conversations use tickets.client_id.
alter table public.ticket_leads
  add column removed_at timestamptz,
  add column edited_at timestamptz,
  add column converted_client_id uuid references public.clients(id) on delete set null;

create or replace function public.gms_lead_import(p_org uuid,p_actor uuid,p_filename text,p_sheet text,p_rows jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare report jsonb;
begin
  if not public.gms_ticket_allowed(p_org,p_actor,'tickets') then raise exception 'lead_forbidden'; end if;
  if p_rows is null or jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows) not between 1 and 250
    then raise exception 'lead_invalid'; end if;
  -- Refresh a more recent report only before a ticket exists. Never switch an address silently.
  with incoming as materialized (
    select r, exists(select from public.ticket_opt_outs o where o.organization_id=p_org and o.address=r->>'business_email') as blocked
    from jsonb_array_elements(p_rows) r
  ), saved as (
    insert into public.ticket_leads as old(organization_id,created_by,filename,sheet,source,data)
    select p_org,p_actor,p_filename,p_sheet,'Dotbot',r from incoming where not blocked order by r->>'lead_id'
    on conflict (organization_id,source,lead_id) do update set
      data=excluded.data,filename=excluded.filename,sheet=excluded.sheet,revision=old.revision+1,updated_at=now()
    where old.removed_at is null and old.converted_client_id is null and old.edited_at is null
      and excluded.data->>'reported_date_sofia' > old.data->>'reported_date_sofia'
      and (old.email='' or old.email=excluded.email)
      and not exists(select from public.tickets t where t.organization_id=p_org and t.raw_id=old.id)
    returning id
  )
  select jsonb_build_object('saved',(select count(*) from saved),'blocked',(select count(*) from incoming where blocked))
    into report;
  return report;
end $$;

create or replace function public.gms_lead_list(p_org uuid,p_actor uuid,p_query text,p_page integer,p_filter text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not public.gms_ticket_allowed(p_org,p_actor,'tickets') then raise exception 'lead_forbidden'; end if;
  with contacts as (
    select l.id,l.updated_at,l.removed_at,t.id ticket_id,t.status ticket_status,l.email,coalesce(t.client_id,l.converted_client_id) client_id,
      exists(select from public.clients c where c.organization_id=p_org and l.email<>'' and lower(btrim(c.email))=l.email) known,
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
      'client_id',p.client_id,'contact_name',l.contact_name,'source',l.source,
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
  if exists(select from public.clients where organization_id=p_org and lower(btrim(email))=p_email)
    then raise exception 'lead_in_clients'; end if;
  if exists(select from public.ticket_opt_outs where organization_id=p_org and address=p_email)
    then raise exception 'lead_blocked'; end if;
  if exists(select from public.tickets t left join public.ticket_leads r on t.raw_id=r.id and r.organization_id=p_org
    left join public.clients c on t.client_id=c.id and c.organization_id=p_org where t.organization_id=p_org and t.status<>'closed'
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

-- Serialize changes with ticket creation and qualification. Keep soft deletions reversible.
create function public.gms_raw_manage(p_org uuid,p_actor uuid,p_lead uuid,p_revision integer,p_cmd jsonb)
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
  archived boolean;
begin
  if not public.gms_ticket_allowed(p_org,p_actor,'tickets') then raise exception 'lead_forbidden'; end if;
  if op is null or op not in ('add','edit','delete','restore','promote') then raise exception 'lead_invalid'; end if;
  if op='promote' and not public.gms_ticket_allowed(p_org,p_actor,'clients') then raise exception 'ticket_forbidden'; end if;

  if op<>'add' then
    -- Lock in the same order as gms_outreach_change. A concurrent start bumps the lead revision.
    select * into t from public.tickets where organization_id=p_org and raw_id=p_lead for update;
    select * into l from public.ticket_leads where organization_id=p_org and id=p_lead for update;
    if not found or l.revision is distinct from p_revision or l.converted_client_id is not null
       or t.client_id is not null or (op='restore') is distinct from (l.removed_at is not null)
      then raise exception 'lead_missing'; end if;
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
    select array_agg(id) filter(where not is_deleted),bool_or(is_deleted) into matched,archived
      from (select id,is_deleted from public.clients where organization_id=p_org and lower(btrim(email))=addr for update) existing;
    if cardinality(matched)>1 or archived then raise exception 'lead_conflict'; end if;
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
    if exists(select from public.clients where organization_id=p_org and lower(btrim(email))=addr)
      then raise exception 'lead_in_clients'; end if;
    if exists(select from public.ticket_leads where organization_id=p_org and email=addr and removed_at is null)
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

revoke all on function public.gms_raw_manage(uuid,uuid,uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.gms_raw_manage(uuid,uuid,uuid,integer,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
