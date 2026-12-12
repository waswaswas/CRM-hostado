'use client'

import { useState, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowUpRight, Check, ChevronLeft, ChevronRight, CircleCheck, Clock3, Inbox, Mail, MessageSquare, Phone, Plus, RefreshCw, Search, Send, X } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import {
  isDue, matches, normalize, outcomes, statuses, validAddress, validate,
  type Ticket, type Board, type Contact, type Command, type Status, type RequestData, type Result
} from '@/lib/tickets/model'
import './tickets.css'

export type TicketApi = {
  search: (org: string, query: string) => Promise<Contact[]>
  save: (req: RequestData) => Promise<Result>
  open: (id?: string) => void
  refresh: () => void
  preview?: boolean
}
const labels: Record<string, string> = {
  create: 'Opened',
  assign: 'Assigned to',
  status: 'Status changed',
  note: 'Internal note',
  incoming: 'Reply logged',
  call: 'Call logged',
  remind: 'Follow-up',
  offer: 'Offer',
  block: 'Opted out',
  restore: 'Email restored',
  link: 'Linked email',
  sent: 'Sent',
  failed: 'Send failed',
}
const format = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Sofia', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
const who = (b: Board, id: string) => b.members.find(x => x.id === id)?.label || 'Former member'
const short = (label: string) => label.split('@')[0].replace(/[._-]/g, ' ')
function Avatar({ name }: { name: string }) {
  const words = short(name).trim().split(/\s+/)
  return <span aria-hidden className={'tk-avatar tone' + (name.charCodeAt(0) % 5)}>
    {(words[0]?.slice(0, 1) + (words[1]?.slice(0, 1) || words[0]?.slice(1, 2))).toUpperCase()}
  </span>
}
export function State({ value }: { value: Status }) { return <span className={'tk-state is-' + value}><i />{statuses[value]}</span> }
function Members({ board }: { board: Board }) {
  return <>{board.members.map(m => <option key={m.id} value={m.id}>{m.label}{m.id === board.me ? ' (me)' : ''}</option>)}</>
}
function Popup({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  // Keep the dialog outside the size container, including in Safari.
  const [target, setTarget] = useState<HTMLElement | null>(null)
  useEffect(() => { setTarget(document.body) }, [])
  if (!target) return null
  return createPortal(<Dialog open onOpenChange={v => { if (!v) close() }}>
    <DialogContent className="tk-pop sm:max-w-[540px]">
      <div className="tk-row">
        <DialogTitle>{title}</DialogTitle>
        <button type="button" className="tk-icon" aria-label="Close dialog" onClick={close}><X size={18} /></button>
      </div>
      {children}
    </DialogContent>
  </Dialog>, target)
}
type Save = (c: Command, done?: () => void) => Promise<void>
type PanelProps = { board: Board; api: TicketApi; save: Save; busy: boolean; error: string }
function NewTicket({ board, api, save, busy, error, close }: PanelProps & { close: () => void }) {
  const [picked, pick] = useState<Contact | undefined>(board.preset)
  const [fresh, setFresh] = useState(false)
  const [query, search] = useState('')
  const [results, setResults] = useState<Contact[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [service, setService] = useState('')
  const [subject, setSubject] = useState('')
  const [email, setEmail] = useState('')
  const similar = board.tickets.filter(t => picked && t.client_id === picked.id && t.status !== 'closed' && normalize(t.service) === normalize(service))
  useEffect(() => {
    if (fresh || picked) return
    let cancelled = false
    setLoading(true);
    setFailed(false)
    const timer = setTimeout(() => api.search(board.organization, query).then(rows => { if (!cancelled) setResults(rows) })
      .catch(() => { if (!cancelled) setFailed(true) }).finally(() => { if (!cancelled) setLoading(false) }), 200)
    return () => { clearTimeout(timer); cancelled = true }
  }, [query, picked, fresh, board.organization, api.search])
  return <Popup title="New ticket" close={close}>
    <form
      className="tk-form"
      onSubmit={e => {
        e.preventDefault()
        const f = new FormData(e.currentTarget)
        void save({
          kind: 'create',
          assigned: String(f.get('assigned')),
          service,
          subject,
          clientId: picked?.id,
          ...(fresh ? { name: String(f.get('name')), company: String(f.get('company')), email } : {}),
          allowSimilar: similar.length > 0 && f.has('confirm')
        }, close)
      }}>
      {picked ? <div className="tk-selected">
        <Avatar name={picked.name} />
        <div className="tk-grow"><b>{picked.name}</b><small>{picked.email || picked.phone}</small></div>
        <button type="button" className="tk-text" onClick={() => pick(undefined)}>Change</button>
      </div> :
        fresh ? <>
          <div className="tk-row">
            <b>New presales contact</b>
            <button type="button" className="tk-text" onClick={() => setFresh(false)}>Search GMS</button>
          </div>
          <label>Email<input type="email" required autoFocus value={email} onChange={e => setEmail(e.target.value)} /></label>
          <div className="tk-pair">
            <label>Name<input name="name" maxLength={160} placeholder="Optional" /></label>
            <label>Company<input name="company" maxLength={160} placeholder="Optional" /></label>
          </div>
        </> : <>
          <label>GMS contact
            <input autoFocus placeholder="Search name, company, phone or email" value={query} onChange={e => search(e.target.value)} />
          </label>
          <div className="tk-results">
            {loading ? 'Searching…' : failed ? 'Could not load contacts. Try again.' : !results.length ? 'No matching contacts.' : results.map(c =>
              <button type="button" key={c.id} onClick={() => pick(c)}>
                <Avatar name={c.name} />
                <span><b>{c.name}</b><small>{[c.company, c.email, c.phone].filter(Boolean).join(' · ')}</small></span>
              </button>)}
          </div>
          <button className="tk-text" type="button" onClick={() => { setFresh(true); setEmail(validAddress(query) ? query : '') }}>
            <Plus size={15} /> Add a new contact
          </button>
        </>}
      <label>Subject
        <input required maxLength={180} placeholder="What are we discussing?" value={subject} onChange={e => setSubject(e.target.value)} />
      </label>
      <div className="tk-pair">
        <label>Service
          <input required list="tk-services" maxLength={90} value={service} onChange={e => setService(e.target.value)} placeholder="e.g. Hosting" />
          <datalist id="tk-services">
            {['Hosting', 'Website migration', 'Web development', 'Business email', 'Maintenance', 'SEO'].map(s => <option key={s}>{s}</option>)}
          </datalist>
        </label>
        <label>Assignee<select name="assigned" defaultValue={board.me}><Members board={board} /></select></label>
      </div>
      {!!similar.length && <div className="tk-alert" key={similar[0].id}>
        <button type="button" className="tk-text" onClick={() => api.open(similar[0].id)}>Open #
          {similar[0].number} ·
          {similar[0].subject}
        </button>
        <label className="tk-check"><input name="confirm" type="checkbox" required /> Create a separate conversation</label>
      </div>}
      {error && <p role="alert" className="tk-alert">{error}</p>}
      <div className="tk-row">
        <small>No email will be sent.</small>
        <button className="tk-primary" disabled={busy || (!fresh && !picked)}>Create ticket <ChevronRight size={16} /></button>
      </div>
    </form>
  </Popup>
}
function Queue({ board: b, api, create }: { board: Board; api: TicketApi; create: () => void }) {
  const [query, setQuery] = useState(''), [view, setView] = useState('Open'), [assigned, setAssigned] = useState(''), [due, setDue] = useState('all'), [page, setPage] = useState(0)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 60000); return () => clearInterval(timer) }, [])
  const filters: Record<string, (t: Ticket) => boolean> = {
    Open: t => t.status !== 'closed',
    Mine: t => t.status !== 'closed' && t.assigned_to === b.me,
    'Action required': t => t.status === 'action',
    'Waiting for reply': t => t.status === 'waiting',
    Closed: t => t.status === 'closed',
    All: () => true
  }
  const base = b.tickets.filter(t => matches(t, query) && (!assigned || assigned === t.assigned_to) && isDue(t, due, now))
  const rows = base.filter(filters[view])
  const pages = Math.max(1, Math.ceil(rows.length / 25)), index = Math.min(page, pages - 1)
  function reset() { setPage(0); setQuery(''); setAssigned(''); setDue('all'); setView('Open') }
  return <>
    <div className="tk-row tk-heading">
      <h1>Tickets</h1>
      <div className="tk-flex">
        <button className="tk-icon" onClick={api.refresh} title="Refresh tickets" aria-label="Refresh tickets">
          <RefreshCw size={17} />
        </button>
        {b.canClient && <button className="tk-primary" onClick={create}><Plus size={17} />New ticket</button>}
      </div>
    </div>
    <div className="tk-tabs">
      {Object.entries(filters).map(([name, test]) => <button key={name} aria-pressed={view === name} onClick={() => { setView(name); setPage(0) }}>
        {name}
        <span>{base.filter(test).length}</span>
      </button>)}
    </div>
    <section className="tk-panel">
      <div className="tk-tools">
        <label className="tk-search">
          <Search size={16} />
          <input aria-label="Search tickets" placeholder="Search tickets, contacts or services" value={query} onChange={e => { setQuery(e.target.value); setPage(0) }} />
        </label>
        <select aria-label="Filter by assignee" value={assigned} onChange={e => { setAssigned(e.target.value); setPage(0) }}>
          <option value="">All assignees</option>
          <Members board={b} />
        </select>
        <select aria-label="Filter by follow-up" value={due} onChange={e => { setDue(e.target.value); setPage(0) }}>
          <option value="all">All follow-ups</option>
          <option value="today">Today</option>
          <option value="overdue">Overdue</option>
          <option value="none">No follow-up</option>
        </select>
      </div>
      <div className="tk-grid tk-grid-header">
        <span>Contact</span>
        <span>Ticket & service</span>
        <span>Status</span>
        <span>Assignee</span>
        <span>Next follow-up</span>
        <span />
      </div>
      {rows.slice(index * 25, index * 25 + 25).map(t => <button key={t.id} className="tk-grid tk-record" onClick={() => api.open(t.id)}>
        <span className="tk-person">
          <Avatar name={t.client.name} />
          <span className="tk-grow"><b>{t.client.name}</b><small>{t.client.company || t.client.email || t.client.phone}</small></span>
        </span>
        <span className="tk-subject"><b>{t.subject}</b><small>#{t.number} · {t.service}</small></span>
        <span><State value={t.status} /></span>
        <span className="tk-owner" title={who(b, t.assigned_to)}>{t.assigned_to === b.me ? 'Me' : short(who(b, t.assigned_to))}</span>
        <span title={t.reminder?.title} className={'tk-due ' + (isDue(t, 'overdue', now) ? 'tk-late' : '')}>
          {t.reminder ? <><Clock3 size={14} />{format(t.reminder.due_at)}</> : '—'}
        </span>
        <ChevronRight className="tk-arrow" size={16} />
      </button>)}
      {!rows.length && <div className="tk-empty">
        <Inbox size={32} />
        <h2>{b.tickets.length ? 'No tickets match this view' : 'Start a conversation'}</h2>
        {b.tickets.length ? <button className="tk-text" onClick={reset}>Reset filters</button> : b.canClient ? <button className="tk-text" onClick={create}>Create the first ticket</button> : <p>New conversations will appear here.</p>}
      </div>}
      <footer className="tk-row">
        <small>{rows.length} {rows.length === 1 ? 'ticket' : 'tickets'} · Sofia time</small>
        {pages > 1 && <div className="tk-flex">
          <button className="tk-icon" disabled={!index} aria-label="Previous page" onClick={() => setPage(index - 1)}>
            <ChevronLeft size={16} />
          </button>
          {index + 1} /
          {pages}
          <button className="tk-icon" disabled={index + 1 === pages} aria-label="Next page" onClick={() => setPage(index + 1)}>
            <ChevronRight size={16} />
          </button>
        </div>}
      </footer>
    </section>
  </>
}

function Conversation({ board: b, api, save, busy, error }: PanelProps) {
  const d = b.selected!, t = d.ticket, c = t.client, closed = t.status === 'closed'
  const [dialog, show] = useState(''), [mode, setMode] = useState<'note' | 'send' | 'incoming' | 'call' | 'link'>('note')
  const [bodies, setBodies] = useState<Record<string, string>>({})
  const [subject, setSubject] = useState(t.subject)
  const [key, setKey] = useState('')
  const [reviewAddress, setReviewAddress] = useState('')
  const body = bodies[mode] || ''
  const close = () => show('')
  const after = () => { setBodies({ ...bodies, [mode]: '' }); close() }
  const disabled = busy || !!t.pending_email_id
  const reason = !b.canSend ? 'Emails permission required.' : !validAddress(c.email) ? 'Add an email address to this contact first.' : d.blocked ? 'This contact has opted out.' : d.sequenceActive ? 'Pause the active offer sequence in Offers before emailing manually.' : ''
  const timeline = useRef<HTMLDivElement>(null)
  useEffect(() => { const el = timeline.current; if (el) el.scrollTop = el.scrollHeight }, [d.events.length])
  const offer = d.offers.find(x => x.id === t.offer_id)
  const latest = [...d.events].reverse().find(e => ['sent', 'incoming', 'link'].includes(e.kind))
  return <>
    <div className="tk-row tk-heading">
      <button className="tk-text" onClick={() => api.open()}><ArrowLeft size={16} />Tickets</button>
      <div className="tk-flex">
        <button className="tk-icon" title="Refresh conversation" aria-label="Refresh conversation" onClick={api.refresh}>
          <RefreshCw size={16} />
        </button>
        <button className="tk-secondary" disabled={disabled} onClick={() => closed ? void save({ kind: 'status', status: 'action' }) : show('close')}>
          <CircleCheck size={16} />
          {closed ? 'Reopen' : 'Close ticket'}
        </button>
      </div>
    </div>
    <div className="tk-detail">
      <section className="tk-panel tk-thread">
        <header>
          <div className="tk-flex"><small>#{t.number} · {t.service}</small><State value={t.status} /></div>
          <h1>{t.subject}</h1>
        </header>
        <div className="tk-history" ref={timeline} role="log" aria-label="Conversation history">
          {d.events.map(e => {
            const message = ['note', 'link', 'sent', 'failed', 'incoming', 'call'].includes(e.kind)
            const label = short(who(b, e.actor_id))
            return message ? <article key={e.id} className={'tk-entry tk-' + e.kind}>
              <div className="tk-row">
                <b>{e.direction === 'inbound' || e.kind === 'incoming' ? c.name : label}</b>
                <small>{format(e.created_at)}</small>
              </div>
              <small>{labels[e.kind]}{e.address ? ' · ' + e.address : ''}</small>
              {e.subject && <strong>{e.subject}</strong>}
              <p>{e.body}</p>
            </article> :
              <div key={e.id} className="tk-activity">
                <Check size={13} />
                <span>{label} · {e.kind === 'create' ? e.body : labels[e.kind] + ' · ' + (e.kind === 'assign' ? short(who(b, e.body)) : e.body)}</span>
                <time>{format(e.created_at)}</time>
              </div>
          })}
        </div>
        {error && !dialog && <p role="alert" className="tk-alert">{error}</p>}
        {t.pending_email_id ? <p className="tk-alert">Awaiting delivery confirmation. Refresh before continuing. Do not resend.</p> : closed ? <p className="tk-alert">Closed · {t.outcome}</p> :
          <form
            className="tk-composer"
            onSubmit={e => {
              e.preventDefault()
              if (mode === 'send') { setKey(crypto.randomUUID()); setReviewAddress(c.email || ''); show('send') }
              else if (mode === 'link') void save({ kind: 'link', ref: String(new FormData(e.currentTarget).get('mail')) }, after)
              else void save({ kind: mode, body }, after)
            }}>
            <div className="tk-modes">
              {([['note', 'Note', MessageSquare], ['send', 'Email', Send], ['incoming', 'Log reply', Mail], ['call', 'Call', Phone], ['link', 'Link email', Inbox]] as const).map(([k, label, Icon]) =>
                !b.canSend && (k === 'link' || k === 'send') ? null : <button type="button" key={k} aria-pressed={k === mode} onClick={() => setMode(k)}><Icon size={14} />{label}</button>)}
            </div>
            {mode === 'link' ? <>{!d.emails.length ? <small>No unlinked emails in your GMS mailbox for this contact.</small> : <>
              <select name="mail" required aria-label="Choose a message">
                <option value="">Choose an email</option>
                {d.emails.map(m => <option key={m.id} value={m.id}>{m.sent_at ? format(m.sent_at) : ''} · {m.direction} · {m.subject}</option>)}
              </select>
              <small>The team will see this email in the ticket.</small></>}</> : <>
              {mode === 'send' && (reason ? <p className="tk-alert">{reason}</p> : <><small>To · {c.email}</small><input aria-label="Subject" required maxLength={180} value={subject} onChange={e => setSubject(e.target.value)} /></>)}
              {!(mode === 'send' && reason) && <textarea
                aria-label="Message"
                value={body}
                rows={4}
                maxLength={20000}
                required
                onChange={e => setBodies({ ...bodies, [mode]: e.target.value })}
                placeholder={{
                  note: 'Write a private note for the team…',
                  send: 'Write your email…',
                  incoming: 'Record the customer’s reply…',
                  call: 'What did you discuss?'
                }[mode]} />}
            </>}
            <div className="tk-row">
              <small>
                {mode === 'send' ? api.preview ? 'Simulation only' : 'One recipient only' : mode === 'incoming' ? 'Pauses linked offer follow-ups' : 'Visible to the team'}
              </small>
              <button disabled={busy || (mode === 'send' && !!reason) || (mode === 'link' ? !d.emails.length : !body.trim())} className="tk-primary">
                {{ note: 'Add note', incoming: 'Log reply', call: 'Log call', link: 'Link email', send: 'Review email' }[mode]}
              </button>
            </div>
          </form>}
      </section>
      <aside className="tk-panel">
        <section>
          <div className="tk-person">
            <Avatar name={c.name} />
            <div className="tk-grow"><b>{c.name}</b><small>{c.company}</small></div>
            {b.canClient && !api.preview && <a aria-label="Open client" href={'/clients/' + c.id}><ArrowUpRight size={18} /></a>}
          </div>
          <p>{c.email || 'No email address'}</p>
          {c.phone && <p>{c.phone}</p>}
          {d.blocked && <b className="tk-late">Opted out</b>}
          {c.email && (!d.blocked || b.canRestore) && <button disabled={disabled} className="tk-text" onClick={() => show('block')}>
            {d.blocked ? 'Restore sales email' : 'Record email opt-out'}
          </button>}
        </section>
        <section>
          <label>Assignee
            <select disabled={disabled || closed} value={t.assigned_to || ''} onChange={e => void save({ kind: 'assign', assigned: e.target.value })}>
              {!b.members.some(m => m.id === t.assigned_to) && <option value={t.assigned_to || ''} disabled>Choose teammate</option>}
              <Members board={b} />
            </select>
          </label>
          {!closed && <label>Status
            <select value={t.status} disabled={disabled} onChange={e => void save({ kind: 'status', status: e.target.value as Status })}>
              {Object.entries(statuses).filter(([k]) => k !== 'closed').map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>}
        </section>
        <section>
          <h2>Next follow-up</h2>
          {t.reminder ? <><b>{t.reminder.title}</b><p>{format(t.reminder.due_at)} · Sofia</p></> : <small>Nothing scheduled</small>}
          {!closed && <div className="tk-flex">
            <button className="tk-text" disabled={disabled || d.blocked} onClick={() => show('remind')}>
              <Clock3 size={14} />
              {t.reminder ? 'Reschedule' : 'Set follow-up'}
            </button>
            {t.reminder && <button className="tk-text" disabled={disabled} onClick={() => void save({ kind: 'remind' })}><Check size={14} />Done</button>}
          </div>}
        </section>
        {b.canOffer && <section>
          <h2>GMS offer</h2>
          {offer && <b>{offer.title} · {offer.status}</b>}
          {d.sequenceActive && <p className="tk-alert">Automatic emails are active.</p>}
          {d.offers.length ? <select aria-label="Linked offer" value={t.offer_id || ''} disabled={disabled || closed} onChange={e => void save({ kind: 'offer', ref: e.target.value })}>
            <option value="">No linked offer</option>
            {d.offers.map(o => <option key={o.id} value={o.id}>{o.title}{o.active ? ' · Active sequence' : ''}</option>)}
          </select> : <small>No offers yet</small>}
          {!api.preview && (!offer || offer.canOpen) && <a className="tk-text" href={offer ? '/offers/' + offer.id : '/offers/new?client_id=' + c.id}>
            {offer ? 'Open offer' : 'Create offer'} <ArrowUpRight size={14} />
          </a>}
        </section>}
      </aside>
    </div>
    {dialog && <Popup
      title={({
        send: api.preview ? 'Simulate sending' : 'Review email',
        close: 'Close ticket',
        remind: 'Next follow-up',
        block: d.blocked ? 'Restore sales email' : 'Record opt-out'
      } as Record<string, string>)[dialog]}
      close={() => { if (!busy) close() }}>
      <form
        className="tk-form"
        onSubmit={e => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          if (dialog === 'send') void save({ kind: 'send', subject, body, address: reviewAddress, key }, after)
          if (dialog === 'block') void save({ kind: d.blocked ? 'restore' : 'block', address: c.email! }, close)
          if (dialog === 'close') void save({ kind: 'status', status: 'closed', outcome: String(f.get('outcome')) }, close)
          if (dialog === 'remind') void save({ kind: 'remind', due: new Date(String(f.get('due'))).toISOString(), title: String(f.get('title')) }, close)
        }}>
        {dialog === 'send' && <><small>To · {reviewAddress}</small><b>{subject}</b><p className="tk-preview">{body}</p>
          {(latest?.kind === 'sent' || latest?.direction === 'outbound') && <p className="tk-alert">The last message was sent by your team.</p>}
          {api.preview && <small>Demo only. No email will leave this browser.</small>}</>}
        {dialog === 'block' && <p>
          {d.blocked ? 'Allow sales email again for ' : 'Stop sales emails and ticket follow-ups across this organization for '}
          <b>{c.email}</b>?
        </p>}
        {dialog === 'close' && <><label>Outcome
          <select required name="outcome" defaultValue="">
            <option value="" disabled>Choose outcome</option>
            {outcomes.map(x => <option key={x}>{x}</option>)}
          </select>
        </label>
          <small>Completes this follow-up and stops any linked offer sequence.</small></>}
        {dialog === 'remind' && <><label>Task
          <input name="title" defaultValue={t.reminder?.title || 'Follow up · #' + t.number} required maxLength={140} />
        </label>
          <label>Date and time ·
            {Intl.DateTimeFormat().resolvedOptions().timeZone}
            <input type="datetime-local" name="due" required />
          </label></>}
        {error && <p role="alert" className="tk-alert">{error}</p>}
        <div className="tk-row">
          <button type="button" disabled={busy} className="tk-secondary" onClick={close}>Cancel</button>
          <button disabled={busy || (dialog === 'send' && (!!reason || disabled || c.email !== reviewAddress))} className="tk-primary">
            {busy ? 'Saving…' : dialog === 'send' ? (api.preview ? 'Simulate send' : 'Send email') : dialog === 'close' ? 'Close ticket' : 'Confirm'}
          </button>
        </div>
      </form>
    </Popup>}
  </>
}
export function Desk({ board, api }: { board: Board; api: TicketApi }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [creating, create] = useState(!!board.preset)
  const lock = useRef(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (notice) { const timer = setTimeout(() => setNotice(''), 3500); return () => clearTimeout(timer) }
  }, [notice])
  const save: Save = async (command, done) => {
    if (lock.current) return
    const t = board.selected?.ticket
    const req = { org: board.organization, ticket: t?.id, revision: t?.revision, command }
    const invalid = validate(req)
    if (invalid) { setError(invalid); return }
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('')
    try {
      const result = await api.save(req)
      if (!result.ok) { setError(result.message); if (command.kind !== 'create') api.refresh(); return }
      done?.()
      if (command.kind === 'create') api.open(result.id)
      else {
        api.refresh();
        setNotice(command.kind === 'send' ? (api.preview ? 'Email simulated' : 'Email sent') : 'Saved')
      }
    } catch { setError('Could not confirm the change. Refresh before trying again.') }
    finally { lock.current = false; setBusy(false) }
  }
  const props = { board, api, save, busy, error }
  return <div className="tk" aria-busy={busy}>
    {notice && <div role="status" className="tk-notice"><Check size={16} />{notice}</div>}
    {board.selected ? <Conversation {...props} /> : <Queue board={board} api={api} create={() => { setError(''); create(true) }} />}
    {creating && !board.selected && <NewTicket {...props} close={() => { if (!busy) { create(false); setError(''); if (board.preset) api.open() } }} />}
  </div>
}
