-- No SMTP calls. Exercise the same RPCs as the application with two organizations.
begin;
insert into auth.users values ('10000000-0000-4000-8000-000000000001'),
 ('10000000-0000-4000-8000-000000000002'),('10000000-0000-4000-8000-000000000003');
set local role service_role;
do $$
declare
  a uuid:='10000000-0000-4000-8000-000000000001';
  b uuid:='10000000-0000-4000-8000-000000000002';
  staff uuid:='10000000-0000-4000-8000-000000000003';
  org1 uuid:=gen_random_uuid(); org2 uuid:=gen_random_uuid(); tid uuid; cid uuid;
  mid uuid:=gen_random_uuid(); offer uuid:=gen_random_uuid(); email_cmd jsonb; create_cmd jsonb;
begin
  if has_function_privilege('authenticated','public.gms_ticket_change(uuid,uuid,uuid,int,jsonb)','execute')
    or has_table_privilege('authenticated','public.tickets','select') then raise exception 'Unexpected direct access'; end if;
  insert into organizations(id) values(org1),(org2);
  insert into organization_members values(org1,a,true,'owner'),(org2,b,true,'admin'),(org1,staff,true,'viewer');
  insert into organization_permissions values(org1,staff,'tickets',true),(org1,staff,'custom',true);
  if not gms_ticket_allowed(org1,staff,'tickets') or gms_ticket_allowed(org1,staff,'email')
    or gms_ticket_allowed(org1,b,'tickets') then raise exception 'Permission mismatch'; end if;
  create_cmd:=jsonb_build_object('kind','create','email','Ana@EXAMPLE.org','service','Hosting','subject','Migration','assigned',staff);
  tid:=gms_ticket_change(org1,a,null,null,create_cmd);
  select client_id into strict cid from tickets where id=tid;
  if (select count(*) from gms_ticket_contacts(org1,a,'ANA')) <> 1 then raise exception 'Missing contact'; end if;
  begin
    perform gms_ticket_change(org1,a,null,null,create_cmd);
    raise exception 'Duplicate contact allowed';
  exception when others then if sqlerrm<>'ticket_duplicate_client' then raise; end if; end;
  begin
    perform gms_ticket_change(org2,b,tid,1,'{"kind":"note","body":"other organization"}');
    raise exception 'Cross-organization edit allowed';
  exception when others then if sqlerrm<>'ticket_missing' then raise; end if; end;
  perform gms_ticket_change(org1,staff,tid,1,'{"kind":"note","body":"Internal"}');
  email_cmd:=jsonb_build_object('kind','send','address','ana@example.org','key',mid,'subject','Quote','body','Hello','html','Hello','sender','test@example.org','senderName','GMS');
  begin
    perform gms_ticket_change(org1,staff,tid,2,email_cmd);
    raise exception 'Missing email permission';
  exception when others then if sqlerrm<>'ticket_forbidden' then raise; end if; end;
  perform gms_ticket_change(org1,a,tid,2,email_cmd);
  begin
    perform gms_ticket_change(org1,a,tid,2,email_cmd);
    raise exception 'Stale send allowed';
  exception when others then if sqlerrm<>'ticket_changed' then raise; end if; end;
  perform gms_ticket_finish(org1,tid,mid,true,'example-1');
  if (select status from tickets where id=tid)<>'waiting' or (select count(*) from interactions where email_id=mid)<>1 then raise exception 'Send not recorded'; end if;
  perform gms_ticket_change(org1,a,tid,4,jsonb_build_object('kind','remind','title','Follow up','due',now()+interval '1 day'));
  perform gms_ticket_change(org1,staff,tid,5,jsonb_build_object('kind','remind','title','Call','due',now()+interval '2 days'));
  if (select count(*) from reminders where not done)<>1 then raise exception 'Duplicate reminders'; end if;
  insert into offers values(offer,org1,cid,'{"recipient_snapshot":{"email":"ana@example.org"}}','Hosting');
  insert into offer_email_enrollments values(org1,offer,cid,'active',now(),now());
  perform gms_ticket_change(org1,a,tid,6,jsonb_build_object('kind','offer','ref',offer));
  begin
    perform gms_ticket_change(org1,a,tid,7,email_cmd);
    raise exception 'Active sequence ignored';
  exception when others then if sqlerrm<>'ticket_sequence' then raise; end if; end;
  perform gms_ticket_change(org1,staff,tid,7,'{"kind":"incoming","body":"Reply"}');
  if exists(select from offer_email_enrollments where status='active') then raise exception 'Offer sequence still active'; end if;
  perform gms_ticket_change(org1,staff,tid,8,'{"kind":"block","address":"ana@example.org"}');
  begin
    perform gms_ticket_change(org1,a,tid,9,email_cmd);
    raise exception 'Opt-out ignored';
  exception when others then if sqlerrm<>'ticket_blocked' then raise; end if; end;
  perform gms_ticket_change(org1,a,tid,9,'{"kind":"restore","address":"ana@example.org"}');
  mid:=gen_random_uuid();
  perform gms_ticket_change(org1,a,tid,10,email_cmd || jsonb_build_object('key',mid));
  perform gms_ticket_finish(org1,tid,mid,false,null);
  if (select status from tickets where id=tid)<>'action' then raise exception 'Failed mail changed status'; end if;
  perform gms_ticket_change(org1,staff,tid,12,'{"kind":"status","status":"closed","outcome":"Accepted"}');
  if exists(select from reminders where not done) then raise exception 'Reminder still open'; end if;
  perform gms_ticket_change(org1,a,tid,13,'{"kind":"status","status":"action"}');
  mid:=gen_random_uuid();
  insert into emails(id,organization_id,owner_id,client_id,subject,from_email,to_email,status,direction)
    values(mid,org1,a,cid,'Reply','other@example.org','sales@example.org','sent','inbound');
  begin
    perform gms_ticket_change(org1,a,tid,14,jsonb_build_object('kind','link','ref',mid));
    raise exception 'Wrong sender allowed';
  exception when others then if sqlerrm<>'ticket_link' then raise; end if; end;
  update emails set from_email='ANA@example.org' where id=mid;
  perform gms_ticket_change(org1,a,tid,14,jsonb_build_object('kind','link','ref',mid));
  if (select count(*) from ticket_events where email_id=mid)<>1 then raise exception 'Email was not linked'; end if;
  raise notice 'Tickets SQL checks passed';
end $$;
rollback;
