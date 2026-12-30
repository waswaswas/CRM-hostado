-- Signature for each personal template. Both NULL means the current GMS default.
-- An empty override omits the signature. Never reassign a missing signature by name.
begin;
set local lock_timeout='5s';
alter table public.outreach_templates
  add column signature_id uuid,
  add column signature_html text,
  add constraint outreach_signature_choice check (
    (signature_id is null or signature_html is null)
    and (signature_html is null or length(signature_html)<=24000)
  );
notify pgrst, 'reload schema';
commit;
