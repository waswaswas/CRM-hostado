import 'server-only'
import { createHash } from 'node:crypto'
import type { ParsedMail } from 'mailparser'
import { normalize, uuid, validAddress } from './model'
import { checked, type ticketSession } from './server'

type UserSession = Awaited<ReturnType<typeof ticketSession>>
export type ReplySession = (UserSession & { scheduled?: false }) |
  (Pick<UserSession,'db' | 'org'> & { scheduled:true })
export type Parent = { ticket: string; to: string; sent: number }
export type ThreadIndex = Map<string, Parent | null>
export type Match = { id: string; ticket: string; sender: string; received: string }

function messageId(value?: string) {
  const id = (value || '').trim().replace(/^<([^<>]+)>$/, '$1')
  return id.length <= 512 && /^[^\s<>@]+@[^\s<>@]+$/.test(id) ? id : ''
}

// IDs are stable across overlapping syncs, IMAP UID changes and different team members.
function eventId(org: string, id: string) {
  const hex = createHash('sha256').update('outreach-reply\0' + org + '\0' + id).digest('hex')
  return [hex.slice(0,8),hex.slice(8,12),'8'+hex.slice(13,16),'a'+hex.slice(17,20),hex.slice(20,32)].join('-')
}

export async function sentThreads({ db, org }: ReplySession, mailbox: string): Promise<ThreadIndex> {
  const threads: ThreadIndex = new Map()
  for (let offset = 0; ; offset += 400) {
    const rows = checked(await db.from('ticket_events')
      .select('id,ticket_id,email_id,created_at,mail:emails!inner(id,provider_message_id,from_email,to_email,metadata)')
      .eq('organization_id',org).eq('kind','sent').eq('mail.organization_id',org)
      .eq('mail.direction','outbound').eq('mail.status','sent').eq('mail.is_deleted',false)
      .not('mail.provider_message_id','is',null).order('id').range(offset,offset+399)) || []
    for (const row of rows) {
      // The email FK is many-to-one. PostgREST returns a single object.
      const mail = Array.isArray(row.mail) ? row.mail[0] : row.mail
      if (!mail || row.email_id !== mail.id || mail.metadata?.gms_ticket !== row.ticket_id ||
          !uuid(row.ticket_id) || normalize(mail.from_email) !== mailbox || !validAddress(mail.to_email)) continue
      const id = messageId(mail.provider_message_id)
      if (!id) continue
      const parent = { ticket: row.ticket_id, to: normalize(mail.to_email), sent: Date.parse(row.created_at) }
      threads.set(id, threads.has(id) ? null : parent)
    }
    if (rows.length < 400) return threads
  }
}

// Never fall back to subject, display name or sender alone. Ambiguous threads stay in the mailbox.
export function matchReply(org: string, mailbox: string, threads: ThreadIndex, mail: ParsedMail, date: Date): Match | null {
  const id = messageId(mail.messageId)
  if (!(date instanceof Date)) return null
  const sender = normalize(mail.from?.value[0]?.address)
  const recipients = [mail.to,mail.cc].flatMap(list => list ? [list].flat() : [])
  if (!id || !Number.isFinite(date.getTime()) || threads.has(id) || mail.from?.value.length !== 1 ||
      !validAddress(sender) || sender === mailbox ||
      !recipients.some(r => r.value.some(a => normalize(a.address) === mailbox))) return null
  const auto = String(mail.headers.get('auto-submitted') || 'no').split(';')[0].trim().toLowerCase()
  if (auto !== 'no' || mail.headers.has('x-autoreply') || mail.headers.has('x-autorespond') ||
      mail.headers.has('list-id') || /^(bulk|list|junk)$/i.test(String(mail.headers.get('precedence'))) ||
      /^(mailer-daemon|postmaster)@/i.test(sender)) return null

  const refs = [mail.inReplyTo || '', ...[mail.references || []].flat()].join(' ').split(/\s+/).map(messageId)
  if (refs.length > 128 || refs.includes(id)) return null
  let ticket: string | undefined
  for (const ref of refs) {
    if (!threads.has(ref)) continue
    const parent = threads.get(ref)
    if (!parent || parent.to !== sender || !Number.isFinite(parent.sent) ||
        parent.sent > date.getTime()+1000 || (ticket && ticket !== parent.ticket)) return null
    ticket = parent.ticket
  }
  return ticket ? { id:eventId(org,id), ticket, sender, received:date.toISOString() } : null
}

export function messageText(mail: ParsedMail) {
  // mailparser converts HTML-only replies to text. Never embed remote HTML in the conversation.
  const text = (mail.text || '').replace(/\r\n?/g,'\n').replace(/\0/g,'').trim()
  if (!text) return mail.attachments.length ? '[Attachment only. Open the original email in the mailbox.]' : ''
  return text.length > 20000 ? text.slice(0,19900).replace(/[\uD800-\uDBFF]$/,'') +
    '\n\n[Message shortened. Open the original email in the mailbox.]' : text
}

// Avoid a separate series of database reads per previously processed message on every poll.
// If a previous run stopped after inserting the message but before changing status, retry that step.
export async function settledReplies(s: ReplySession, ids: string[]) {
  const settled = new Set<string>()
  if (!ids.length) return settled
  const known = checked(await s.db.from('ticket_events').select('id,ticket_id,created_at')
    .eq('organization_id',s.org).eq('kind','incoming').in('id',ids)) || []
  if (!known.length) return settled
  const tickets = checked(await s.db.from('tickets').select('id,status')
    .eq('organization_id',s.org).in('id',Array.from(new Set(known.map(e => e.ticket_id))))) || []
  for (const ticket of tickets) {
    const received = known.filter(e => e.ticket_id === ticket.id)
    if (ticket.status === 'action') {
      received.forEach(e => settled.add(e.id))
      continue
    }
    const last = checked(await s.db.from('ticket_events').select('created_at')
      .eq('organization_id',s.org).eq('ticket_id',ticket.id).in('kind',['status','sent','link'])
      .order('created_at',{ascending:false}).limit(1))
    if (last?.length) for (const e of received) {
      if (Date.parse(last[0].created_at) >= Date.parse(e.created_at)) settled.add(e.id)
    }
  }
  return settled
}

export async function saveReply(s: ReplySession, match: Match, read: () => Promise<string>) {
  const { db,org } = s
  const scope = { organization_id:org, ticket_id:match.ticket }
  const ticket = checked(await db.from('tickets')
    .select('id,client_id,raw_id,status,revision,pending_email_id,offer_id')
    .eq('organization_id',org).eq('id',match.ticket).maybeSingle())
  if (!ticket || ticket.pending_email_id) return false
  const current = ticket.client_id
    ? checked(await db.from('clients').select('email').eq('organization_id',org)
      .eq('id',ticket.client_id).eq('is_deleted',false).maybeSingle())
    : checked(await db.from('ticket_leads').select('email').eq('organization_id',org)
      .eq('id',ticket.raw_id).is('removed_at',null).maybeSingle())
  if (normalize(current?.email) !== match.sender) return false

  const events = () => db.from('ticket_events')
  const existing = checked(await events().select('id,ticket_id,created_at').eq('organization_id',org)
    .eq('id',match.id).eq('kind','incoming').maybeSingle())
  if (existing && existing.ticket_id !== match.ticket) return false
  if (!existing) {
    const body = await read()
    if (!body) return false
    const result = await events().insert({ ...scope, id:match.id, actor_id:null, kind:'incoming',
      created_at:match.received, body })
    if (result.error?.code === '23505') return false
    checked(result)
  }

  // Reconcile an interrupted write on retry. Do not reverse a later send, close or manual status change.
  const received = existing?.created_at || match.received
  if (ticket.status !== 'action' || !existing) {
    const later = checked(await events().select('id').match(scope).in('kind',['status','sent','link'])
      .gte('created_at',received).limit(1))
    if (!later?.length) {
      if (s.scheduled) {
        // The reply itself is the audit event. A background run must never act as a team member.
        // Stop the linked sequence first so interrupted work remains retryable on the next scan.
        const now = new Date().toISOString()
        if (ticket.offer_id && ticket.client_id) {
          checked(await db.from('offer_email_enrollments')
            .update({status:'stopped',next_send_at:null,updated_at:now})
            .match({organization_id:org,offer_id:ticket.offer_id,client_id:ticket.client_id,status:'active'})
            .lte('created_at',received))
        }
        // The same version guard as the interactive command protects a newer manual change or send.
        const updated = checked(await db.from('tickets')
          .update({status:'action',outcome:null,revision:ticket.revision+1,updated_at:now})
          .match({organization_id:org,id:match.ticket,revision:ticket.revision})
          .is('pending_email_id',null).select('id').maybeSingle())
        return !existing || !!updated
      }
      // The existing versioned command also stops only this ticket's linked offer sequence.
      const change = await db.rpc('gms_outreach_change', { p_org:org, p_actor:s.me, p_ticket:match.ticket,
        p_version:ticket.revision, p_cmd:{kind:'status',status:'action',outreach:true} })
      if (change.error && !['ticket_changed','ticket_pending'].includes(change.error.message)) checked(change)
      return !existing || !change.error
    }
  }
  return !existing
}
