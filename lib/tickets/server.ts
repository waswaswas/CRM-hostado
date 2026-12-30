import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { getCurrentOrganizationId } from '@/app/actions/organizations'
import { outreachLanguage, type Language, matchesMailbox, normalize, uuid, type Board, type Entry, type Ticket } from './model'

// Production has the Outreach schema. Local and preview builds require an explicit opt-in.
export function dotbotMode() {
  const mode = process.env.GMS_DOTBOT_MODE
  if (mode === 'enabled' || (!mode && process.env.VERCEL_ENV === 'production')) return 'enabled'
  if (mode === 'preview' || (!mode && process.env.NODE_ENV === 'development')) return 'preview'
  return 'off'
}

export class TicketError extends Error { }
type DB = NonNullable<ReturnType<typeof createAdminClient>>
export function checked<T>(res: { data: T; error: { message: string } | null }) {
  if (res.error) throw new Error(res.error.message)
  return res.data
}
export async function ticketSession(expected?: string) {
  const client = await createClient()
  const [auth, org] = await Promise.all([client.auth.getUser(), getCurrentOrganizationId()])
  const me = auth.data.user?.id
  if (!me || !org || (expected && org !== expected)) throw new TicketError('Sign in and select the correct organization.')
  const db = createAdminClient()
  if (!db) throw new TicketError('Outreach requires the GMS server configuration.')
  const allowed = async (permission: string) => checked(await db.rpc('gms_ticket_allowed', { org, actor: me, permission })) === true
  if (!await allowed('tickets')) throw new TicketError('Outreach access is required.')
  return { db, org, me, allowed }
}
type Session = Awaited<ReturnType<typeof ticketSession>>
const contactFields = 'id,name,email,phone,company'
async function allRows<T>(read: (start: number, end: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const rows: T[] = []
  for (let from = 0; ; from += 400) {
    const page = (checked(await read(from, from + 399)) || []) as T[]
    rows.push(...page)
    if (page.length < 400) return rows
  }
}
async function loadTickets({ db, org }: Session, clientId?: string, ticketId?: string, includeRaw = false) {
  const rows = await allRows<Ticket & { origin?: { outreach_language: Language | null; market: string }; reminders: { title: string; due_at: string; done: boolean }[] }>((start, end) => {
    let q = db.from('tickets').select(`id,number,subject,service,client_id,assigned_to,offer_id,status,outcome,revision,updated_at,pending_email_id,
      client:clients!inner(${contactFields}),reminders(title,due_at,done)${includeRaw ? ",origin:ticket_leads!tickets_lead_fk(outreach_language,market:data->>market)" : ""}`)
      .eq('organization_id', org).eq('client.organization_id', org).eq('client.is_deleted', false)
      .eq('reminders.organization_id', org).eq('reminders.done', false)
      .order('updated_at', { ascending: false }).order('id')
    if (includeRaw) q = q.eq('origin.organization_id', org)
    if (clientId) q = q.eq('client_id', clientId)
    if (ticketId) q = q.eq('id', ticketId)
    return q.range(start, end)
  })
  return rows.map(({ reminders, origin, ...ticket }) => ({ ...ticket, ...(origin && { language: outreachLanguage(origin) }), reminder: reminders?.[0] ?? null }))
}
// Keep client and raw tickets separate. With the module off, don't query the optional relation.
async function loadRawTickets({ db, org }: Session, ticketId?: string) {
  type Raw = Ticket & {
    raw_reminder: Ticket['reminder']
    raw: { id: string; contact_name: string; email: string; outreach_language: Language | null; data: { market?: string; company_or_project: string; business_phone: string } }
  }
  const rows = await allRows<Raw>((start, end) => {
    let q = db.from('tickets').select('id,number,subject,service,client_id,raw_id,assigned_to,offer_id,status,outcome,revision,updated_at,pending_email_id,raw_reminder,raw:ticket_leads!tickets_lead_fk!inner(id,contact_name,email,data,outreach_language)')
      .eq('organization_id', org).eq('raw.organization_id', org).is('client_id', null)
      .order('updated_at', { ascending: false }).order('id')
    if (ticketId) q = q.eq('id', ticketId)
    return q.range(start, end)
  })
  return rows.map(({ raw, raw_reminder, ...t }): Ticket => ({
    ...t, reminder: raw_reminder, language: outreachLanguage({ market: raw.data.market, outreach_language: raw.outreach_language }),
    recipientName: raw.contact_name, client: { id: raw.id, name: raw.contact_name || raw.data.company_or_project || raw.email,
      email: raw.email, company: raw.data.company_or_project || null, phone: raw.data.business_phone || null }
  }))
}
async function loadMembers({ db, org, me }: Session) {
  const [members, grants] = await Promise.all([
    db.from('organization_members').select('user_id,role').eq('organization_id', org).eq('is_active', true),
    db.from('organization_permissions').select('user_id').eq('organization_id', org).eq('feature', 'tickets').eq('has_access', true)
  ])
  const granted = new Set(checked(grants)?.map(x => x.user_id))
  const staff = (checked(members) || []).filter(x => ['owner', 'admin'].includes(x.role) || granted.has(x.user_id))
  const profiles = checked(await db.from('user_profiles').select('id,email').in('id', staff.map(x => x.user_id))) || []
  const labels = new Map(profiles.map(x => [x.id, x.email]))
  return {
    canRestore: staff.some(x => x.user_id === me && ['owner', 'admin'].includes(x.role)),
    members: staff.map(x => ({ id: x.user_id, label: labels.get(x.user_id) || 'User ' + x.user_id.slice(0, 6) }))
  }
}
async function loadDetail(s: Session, ticket: Ticket, canOffer: boolean, canSend: boolean) {
  const { db, org, me } = s
  const clientId = ticket.client_id
  type Mail = { id: string; subject: string; from_email: string; to_email: string; body_text: string; body_html: string | null; direction: string; is_deleted: boolean; organization_id: string; client_id: string | null }
  const [rows, offers, sequences, blocked, available] = await Promise.all([
    allRows<Entry & { mail: Mail | null }>((start, end) => db.from('ticket_events')
      .select('id,created_at,kind,actor_id,body,email_id,mail:emails(id,subject,from_email,to_email,body_text,body_html,direction,is_deleted,organization_id,client_id)')
      .eq('organization_id', org).eq('ticket_id', ticket.id).order('created_at').order('id').range(start, end)),
    canOffer && clientId ? db.from('offers').select('id,title,status,owner_id').eq('organization_id', org).eq('client_id', clientId).order('created_at', { ascending: false }) : null,
    clientId ? db.from('offer_email_enrollments').select('offer_id').eq('organization_id', org).eq('client_id', clientId).eq('status', 'active') : { data: [] as {offer_id:string}[], error: null },
    isSuppressed(db, org, [ticket.client.email]),
    canSend && clientId ? db.from('emails').select('id,subject,direction,sent_at,from_email,to_email,used:ticket_events(id)').eq('organization_id', org)
      .eq('owner_id', me).eq('client_id', clientId).eq('status', 'sent').eq('is_deleted', false)
      .is('used', null).order('sent_at', { ascending: false }).limit(100) : null,
  ])
  const active = new Set(checked(sequences)?.map(x => x.offer_id))
  const events: Entry[] = rows.map(({ mail, ...event }) => {
    if (!mail || mail.is_deleted || mail.organization_id !== org || mail.client_id !== clientId) return event
    return {
      ...event,
      subject: mail.subject,
      body: mail.body_text || event.body,
      // Preserve the actual sent snapshot. Never reconstruct old signatures from the current profile.
      sentHtml: event.kind === 'sent' && event.email_id === mail.id && mail.direction === 'outbound' &&
        mail.body_html && mail.body_html.length <= 256000 ? mail.body_html : undefined,
      address: mail.direction === 'inbound' ? mail.from_email : mail.to_email,
      direction: mail.direction
    }
  })
  return {
    ticket,
    events,
    blocked,
    offers: (offers ? checked(offers) || [] : []).map(o => ({ id: o.id, title: o.title, status: o.status, canOpen: o.owner_id === me, active: active.has(o.id) })),
    emails: (available ? checked(available) || [] : []).filter(mail => matchesMailbox(ticket.client.email, mail)).map(({ id, subject, direction, sent_at }) => ({ id, subject, direction, sent_at })),
    sequenceActive: !!ticket.offer_id && active.has(ticket.offer_id)
  }
}
async function personalLibrary({ db, org, me }: Session, canSend: boolean): Promise<Board['library']> {
  const scope = { organization_id: org, owner_id: me }
  try {
    const [templates, signatures] = await Promise.all([
      db.from('outreach_templates').select('id,slot,revision,name,language,subject,body,signature_id,signature_html').match(scope).order('slot'),
      canSend ? db.from('email_signatures').select('id,name,text_content,html_content,is_default').match(scope)
        .order('is_default', { ascending: false }).order('name') : null
    ])
    return { templates: checked(templates) || [], signatures: signatures?.data || [], signatureError: !!signatures?.error }
  } catch { return null } // A failed template read must not disable ticket handling.
}

export async function board(ticketId?: string, includeRaw = false): Promise<Board> {
  const s = await ticketSession()
  if (ticketId && !uuid(ticketId)) throw new TicketError('Invalid identifier.')
  const sendPermission = s.allowed('email')
  const [linked, raw, team, canSend, canOffer, canClient, library] = await Promise.all([
    loadTickets(s, undefined, ticketId, includeRaw), includeRaw ? loadRawTickets(s, ticketId) : [],
    loadMembers(s), sendPermission, s.allowed('offers'), s.allowed('clients'),
    includeRaw ? sendPermission.then(allowed => personalLibrary(s, allowed)) : undefined
  ])
  const known = new Set(linked.map(t => t.id))
  const tickets = [...linked, ...raw.filter(r => !known.has(r.id))].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  const ticket = tickets.find(t => t.id === ticketId)
  if (ticketId && !ticket) throw new TicketError('Ticket not found in this organization.')
  return {
    organization: s.org,
    me: s.me,
    ...team,
    canSend,
    canOffer,
    canClient,
    tickets,
    library,
    selected: ticket ? await loadDetail(s, ticket, canOffer, canSend) : undefined
  }
}
export async function clientRows(id: string) {
  if (!uuid(id)) throw new TicketError('Invalid contact.')
  const s = await ticketSession()
  if (!await s.allowed('clients')) throw new TicketError('Clients access required.')
  return loadTickets(s, id)
}
export async function isSuppressed(db: DB, org: string, recipients: (string | null | undefined)[]) {
  const addresses = Array.from(new Set(recipients.map(normalize).filter(Boolean)))
  if (!addresses.length) return false
  const rows = checked(await db.from('ticket_opt_outs').select('address').eq('organization_id', org).in('address', addresses).limit(1))
  return !!rows?.length
}
