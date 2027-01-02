-- Apply after migration_outreach_templates.sql. Preserve the existing list RPC for older clients.
begin;
create function public.gms_raw_contacts_page(p_org uuid,p_actor uuid,p_query text,p_page integer,p_filter text,p_source text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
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
      'blocked',p.blocked,'known',p.known,'removed',p.removed_at is not null)
    order by p.updated_at desc,p.id),'[]'::jsonb)) into result
    from page p join public.ticket_leads l on l.id=p.id and l.organization_id=p_org;
  return result;
end $$;
revoke all on function public.gms_raw_contacts_page(uuid,uuid,text,integer,text,text) from public, anon, authenticated;
grant execute on function public.gms_raw_contacts_page(uuid,uuid,text,integer,text,text) to service_role;
commit;
