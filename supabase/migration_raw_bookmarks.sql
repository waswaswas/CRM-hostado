-- Team bookmarks and assignments. A linked ticket owns its assignment.
begin;
alter table public.ticket_leads add column bookmarked boolean not null default false,
  add column assigned_to uuid references auth.users(id) on delete set null;

create function public.gms_raw_bookmark(p_org uuid,p_actor uuid,p_lead uuid,p_revision integer,p_value boolean)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if public.gms_ticket_allowed(p_org,p_actor,'tickets') is not true then raise exception 'lead_forbidden'; end if;
  update public.ticket_leads set bookmarked=p_value
    where organization_id=p_org and id=p_lead and revision=p_revision and removed_at is null and converted_client_id is null;
  if not found then raise exception 'lead_missing'; end if;
  return p_lead;
end $$;
revoke all on function public.gms_raw_bookmark(uuid,uuid,uuid,integer,boolean) from public, anon, authenticated;
grant execute on function public.gms_raw_bookmark(uuid,uuid,uuid,integer,boolean) to service_role;

create function public.gms_raw_assign(p_org uuid,p_actor uuid,p_lead uuid,p_revision integer,p_cmd jsonb)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  target uuid := (p_cmd->>'assigned')::uuid;
  tid uuid := (p_cmd->>'ticket')::uuid;
  ver integer := (p_cmd->>'version')::integer;
begin
  if public.gms_ticket_allowed(p_org,p_actor,'tickets') is not true then raise exception 'lead_forbidden'; end if;
  if target is not null and public.gms_ticket_allowed(p_org,target,'tickets') is not true then raise exception 'ticket_assignee'; end if;
  if tid is not null then
    if target is null or ver is null then raise exception 'ticket_assignee'; end if;
    if not exists(select from public.tickets t join public.ticket_leads l on l.id=t.raw_id and l.organization_id=t.organization_id
      where t.organization_id=p_org and t.id=tid and t.raw_id=p_lead and t.client_id is null and l.revision=p_revision
      and l.removed_at is null and l.converted_client_id is null) then raise exception 'lead_missing'; end if;
    perform public.gms_outreach_change(p_org,p_actor,tid,ver,jsonb_build_object('kind','assign','assigned',target,'outreach',true));
  else
    update public.ticket_leads set assigned_to=target,revision=revision+1
      where organization_id=p_org and id=p_lead and revision=p_revision and removed_at is null and converted_client_id is null
      and not exists(select from public.tickets where organization_id=p_org and raw_id=p_lead);
    if not found then raise exception 'lead_missing'; end if;
  end if;
  return p_lead;
end $$;
revoke all on function public.gms_raw_assign(uuid,uuid,uuid,integer,jsonb) from public, anon, authenticated;
grant execute on function public.gms_raw_assign(uuid,uuid,uuid,integer,jsonb) to service_role;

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
  if l.assigned_to is not null and public.gms_ticket_allowed(p_org,l.assigned_to,'tickets') is not true then raise exception 'ticket_assignee'; end if;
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
    values(p_org,l.id,p_actor,coalesce(l.assigned_to,p_actor),btrim(p_subject),btrim(p_service)) returning id into tid;
  insert into public.ticket_events(organization_id,ticket_id,actor_id,kind,body)
    values(p_org,tid,p_actor,'create','Outreach ticket opened · '||l.source);
  return tid;
end $$;

create or replace function public.gms_raw_contacts_page(p_org uuid,p_actor uuid,p_query text,p_page integer,p_filter text,p_source text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if public.gms_ticket_allowed(p_org,p_actor,'tickets') is not true then raise exception 'lead_forbidden'; end if;
  with contacts as (
    select l.id,l.updated_at,l.bookmarked,l.removed_at,t.id ticket_id,t.status ticket_status,t.revision ticket_version,
      case when t.id is null then l.assigned_to else t.assigned_to end assignee,l.email,coalesce(t.client_id,l.converted_client_id) client_id,
      exists(select from public.clients c where c.organization_id=p_org and not c.is_deleted and l.email<>'' and lower(btrim(c.email))=l.email) known,
      exists(select from public.ticket_opt_outs o where o.organization_id=p_org and o.address=l.email) blocked
    from public.ticket_leads l
    left join public.tickets t on t.organization_id=p_org and t.raw_id=l.id
    where l.organization_id=p_org
      and (p_source='' or coalesce(nullif(l.data->>'source_platform',''),l.source)=p_source)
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
        when 'bookmarked' then bookmarked
        when 'eligible' then ticket_id is null and not known and not blocked
        else true end
    end
  ), page as (
    select * from pool order by updated_at desc,id offset (greatest(p_page,0)*25) limit 25
  )
  select jsonb_build_object(
    'sources',array(select distinct coalesce(nullif(l.data->>'source_platform',''),l.source) as platform
      from public.ticket_leads l where l.organization_id=p_org order by platform),
    'total',(select count(*) from pool),'rows',coalesce(jsonb_agg(
    l.data || jsonb_build_object('id',l.id,'filename',l.filename,'sheet',l.sheet,'revision',l.revision,'ticket_id',p.ticket_id,
      'outreach_language',l.outreach_language,'client_id',p.client_id,'contact_name',l.contact_name,'source',l.source,
      'assigned_to',p.assignee,'ticket_version',p.ticket_version,'ticket_closed',coalesce(p.ticket_status='closed',false),
      'bookmarked',p.bookmarked,'blocked',p.blocked,'known',p.known,'removed',p.removed_at is not null)
    order by p.updated_at desc,p.id),'[]'::jsonb)) into result
    from page p join public.ticket_leads l on l.id=p.id and l.organization_id=p_org;
  return result;
end $$;
revoke all on function public.gms_raw_contacts_page(uuid,uuid,text,integer,text,text) from public, anon, authenticated;
grant execute on function public.gms_raw_contacts_page(uuid,uuid,text,integer,text,text) to service_role;
commit;
