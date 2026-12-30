export const statuses = {
  new: 'New', waiting: 'Waiting for reply', action: 'Action required', closed: 'Closed',
} as const
export const outcomes = ['Accepted', 'Declined', 'No response', 'Other'] as const
export type Status = keyof typeof statuses
export type Member = { id: string; label: string }
export type Contact = { id: string; name: string; company: string | null; email: string | null; phone: string | null }
export type Language = 'BG' | 'INT'
export function outreachLanguage(data: { outreach_language?: Language | null; market?: string }) {
  return data.outreach_language ?? (/^INTL?$/i.test(data.market?.trim() || '') ? 'INT' : 'BG')
}
export type Ticket = {
  language?: Language; recipientName?: string
  id: string; number: number; subject: string; service: string; status: Status
  client_id: string | null; raw_id?: string; client: Contact; assigned_to: string; offer_id: string | null
  revision: number; updated_at: string; outcome: string | null; pending_email_id: string | null
  reminder: { due_at: string; title: string } | null
}
export type Entry = {
  id: string; created_at: string; actor_id: string; kind: string; body: string
  email_id?: string | null; subject?: string; address?: string; direction?: string; sentHtml?: string
}
export type OfferRef = { id: string; title: string; status: string; active: boolean; canOpen: boolean }
export type Detail = {
  ticket: Ticket; sequenceActive: boolean; events: Entry[]; offers: OfferRef[]; blocked: boolean
  emails: { id: string; subject: string; direction: string; sent_at: string }[]
}
export type Board = {
  library?: import('./templates').Library | null
  organization: string; me: string; members: Member[]; tickets: Ticket[]
  canSend: boolean; canOffer: boolean; canClient: boolean; canRestore: boolean
  selected?: Detail
}
export type Command =
  | {
    kind: 'create'; clientId?: string; name?: string; email?: string; company?: string
    subject: string; service: string; assigned: string; allowSimilar?: boolean
  }
  | { kind: 'status'; status: Status; outcome?: string }
  | { kind: 'assign'; assigned: string }
  | { kind: 'note' | 'incoming' | 'call'; body: string }
  | { kind: 'remind'; due?: string; title?: string }
  | { kind: 'offer' | 'link'; ref: string }
  | { kind: 'block' | 'restore' | 'promote'; address: string }
  | { kind: 'send'; subject: string; body: string; address: string; key: string; signatureHtml?: string }
export type RequestData = { org: string; ticket?: string; revision?: number; command: Command }
export type Result = { ok: true; id: string } | { ok: false; message: string }
export const uuid = (x: unknown): x is string =>
  typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x)
export function validAddress(value: unknown): value is string {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return false
  const address = value.trim()
  const [local, domain] = address.split('@')
  return address.length <= 254 && local.length <= 64 && !!domain &&
    !local.startsWith('.') && !local.endsWith('.') && !address.includes('..') &&
    domain.split('.').every(part => part.length <= 63 && !part.startsWith('-') && !part.endsWith('-')) &&
    /^[a-z0-9._%+'!#$&*=?^`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value.trim())
}
export function normalize(value?: string | null) { return value?.trim().toLowerCase() || '' }

export function matchesMailbox(contact: string | null, mail: { direction: string; from_email: string; to_email: string }) {
  const address = normalize(contact)
  return validAddress(address) && (mail.direction === 'inbound' ? normalize(mail.from_email) === address :
    mail.direction === 'outbound' && normalize(mail.to_email) === address)
}

export function validate(data: RequestData) {
  const cmd = data?.command
  const line = (s: unknown, length: number) => typeof s === 'string' && !!s.trim() &&
    s.trim().length <= length && !/[\u0000-\u001f\u007f]/.test(s)
  const text = (s: unknown) => typeof s === 'string' && !!s.trim() && s.length <= 20000 && !s.includes('\0')
  if (!cmd || !uuid(data.org)) return 'Invalid request.'
  if (cmd.kind !== 'create' && (!uuid(data.ticket) || !Number.isSafeInteger(data.revision))) return 'Refresh the ticket.'
  switch (cmd.kind) {
    case 'create':
      if (!uuid(cmd.assigned) || !line(cmd.subject, 180) || !line(cmd.service, 90)) return 'Enter a subject, service and assignee.'
      if (cmd.clientId ? !uuid(cmd.clientId) : !validAddress(cmd.email)) return 'Select a contact or enter one email address.'
      if ((cmd.name && !line(cmd.name, 160)) || (cmd.company && !line(cmd.company, 160))) return 'Check the contact details.'
      break
    case 'status':
      if (!Object.hasOwn(statuses, cmd.status) || (cmd.status === 'closed' &&
        !outcomes.some(x => x === cmd.outcome))) return 'Choose a status and closing reason.'
      break
    case 'assign': if (!uuid(cmd.assigned)) return 'Choose an assignee.'; break
    case 'note': case 'incoming': case 'call': if (!text(cmd.body)) return 'Enter a message (up to 20,000 characters).'; break
    case 'remind':
      if (cmd.due !== undefined && (!line(cmd.title, 140) || !Number.isFinite(Date.parse(cmd.due)) ||
        Date.parse(cmd.due) <= Date.now())) return 'Enter a title and a future date.'
      break
    case 'offer': if (cmd.ref !== '' && !uuid(cmd.ref)) return 'Choose an offer.'; break
    case 'link': if (!uuid(cmd.ref)) return 'Choose an email.'; break
    case 'restore': case 'block': case 'promote': if (!validAddress(cmd.address)) return 'Check the email address.'; break
    case 'send':
      if (cmd.signatureHtml !== undefined && (typeof cmd.signatureHtml !== 'string' || cmd.signatureHtml.length > 24000 || cmd.signatureHtml.includes('\0'))) return 'Check the HTML signature.'
      if (!validAddress(cmd.address) || !uuid(cmd.key) || !line(cmd.subject, 180) || !text(cmd.body))
        return 'Check the recipient, subject and message.'
      break
    default: return 'Unknown action.'
  }
  return null
}
export function dayKey(iso: string | Date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Sofia', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
}
export function isDue(ticket: Ticket, filter: string, now: Date) {
  const due = ticket.reminder?.due_at
  if (filter === 'all') return true
  if (ticket.status === 'closed') return false
  if (filter === 'none') return !due
  if (!due) return false
  return filter === 'today' ? dayKey(due) === dayKey(now) : Date.parse(due) < now.getTime()
}
export function matches(t: Ticket, query: string) {
  const c = t.client
  const haystack = normalize([t.subject, t.service, c.name, c.company, c.email, c.phone, '#' + t.number].join(' '))
  return normalize(query).split(/\s+/).every(token => haystack.includes(token))
}
export function emailHtml(text: string) {
  return '<div style="font:15px/1.6 sans-serif">' + text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>') + '</div>'
}
