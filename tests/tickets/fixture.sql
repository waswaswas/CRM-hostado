-- Only for the empty, ephemeral cluster created by postgres.sh.
do $$ begin
  if current_user <> 'gms_local' or to_regclass('public.clients') is not null then
    raise exception 'Expected a disposable GMS test cluster';
  end if;
end $$;
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
create table auth.users(id uuid primary key);
create table organizations(id uuid primary key, is_active boolean default true);
create table organization_members(organization_id uuid,user_id uuid,is_active boolean,role text);
create table organization_permissions(organization_id uuid,user_id uuid,feature text check(feature in ('clients','offers','email','custom')),has_access boolean);
create table clients(id uuid primary key default gen_random_uuid(), organization_id uuid, owner_id uuid, name text not null,
 email text, company text,phone text,is_deleted boolean default false,client_type text,status text,source text,created_at timestamptz default now());
create table offers(id uuid primary key, organization_id uuid,client_id uuid, metadata jsonb, title text);
create table offer_email_enrollments(organization_id uuid,offer_id uuid,client_id uuid,status text,next_send_at timestamptz,updated_at timestamptz);
create table emails(id uuid primary key, organization_id uuid, owner_id uuid,client_id uuid,subject text,
 body_text text,body_html text,from_email text,from_name text,to_email text,status text,folder text,direction text,metadata jsonb,
 is_deleted boolean default false,sent_at timestamptz,provider_message_id text,error_message text,scheduled_at timestamptz);
create table interactions(client_id uuid,organization_id uuid,type text,direction text,date timestamptz,subject text,notes text,email_id uuid);
create table reminders(id uuid primary key default gen_random_uuid(),organization_id uuid,client_id uuid,title text,due_at timestamptz,done boolean default false);
alter table reminders enable row level security;
grant select,insert,update,delete on all tables in schema public to service_role;
