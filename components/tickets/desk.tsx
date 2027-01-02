'use client'

import { useState, useEffect, useRef } from 'react'
import { Avatar, Popup } from './parts'
import { FileSpreadsheet, ArrowLeft, ArrowUpRight, Check, ChevronLeft, ChevronRight, CircleCheck, Clock3, Inbox, Mail, MessageSquare, Phone, Plus, RefreshCw, Search, Send } from 'lucide-react'
import {
  isDue, matches, outcomes, statuses, validAddress, validate,
  type Ticket, type Board, type Command, type Status, type RequestData, type Result
} from '@/lib/tickets/model'
import { RawContacts, type RawApi, type RawDialog } from './dotbot/contacts'
import { Templates, TemplatePicker } from './templates'
import { renderMail } from '@/lib/tickets/signature'
import { EmailPreview, SentMessage, SignatureField, selectedSignature } from './signature'
import { personalize, type SignatureChoice, type Template } from '@/lib/tickets/templates'
import './tickets.css'

export type TicketApi = {
  replyControl?: React.ReactNode
  raw?: RawApi
  save: (req: RequestData) => Promise<Result>
  open: (id?: string, template?: string) => void
  changeTemplate?: typeof import('@/app/actions/outreach-templates').changeTemplate
  templateId?: string | null
  refresh: () => void
  preview?: boolean
  leadMode?: 'off' | 'preview' | 'enabled'
  showClient?: (id: string) => void
}
const labels: Record<string, string> = {
  create: 'Opened',
  promote: 'Clients',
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
const sofiaTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Sofia', day: 'numeric', month: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function format(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  // Safari and Node use different date/time separators. Keep the rendered text identical.
  const parts = sofiaTime.formatToParts(date)
  const { day, month, hour, minute } = Object.fromEntries(parts.map(({ type, value }) => [type, value] as const))
  return `${Number(day)} ${months[Number(month) - 1]}, ${hour}:${minute}`
}
const who = (b: Board, id: string) => b.members.find(x => x.id === id)?.label || 'Former member'
const short = (label: string) => label.split('@')[0].replace(/[._-]/g, ' ')
export function State({ value }: { value: Status }) { return <span className={'tk-state is-' + value}><i />{statuses[value]}</span> }
function Members({ board }: { board: Board }) {
  return <>{board.members.map(m => <option key={m.id} value={m.id}>{m.label}{m.id === board.me ? ' (me)' : ''}</option>)}</>
}
type Save = (c: Command, done?: () => void) => Promise<void>
type PanelProps = { board: Board; api: TicketApi; save: Save; busy: boolean; error: string }
function Queue({ board: b, api }: { board: Board; api: TicketApi }) {
  const [dialog, show] = useState<RawDialog>(null)
  const [count, setCount] = useState<number>()
  const [reload, bump] = useState(0)
  const [query, setQuery] = useState(''), [view, setView] = useState(api.raw ? 'Raw contacts' : 'Open'), [assigned, setAssigned] = useState(''), [due, setDue] = useState('all'), [page, setPage] = useState(0)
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
  const raw = view === 'Raw contacts'
  const templates = view === 'Templates'
  const rows = raw || templates ? [] : base.filter(filters[view])
  const pages = Math.max(1, Math.ceil(rows.length / 25)), index = Math.min(page, pages - 1)
  function reset() { setPage(0); setQuery(''); setAssigned(''); setDue('all'); setView('Open') }
  return <>
    <div className="tk-row tk-heading">
      <h1>Outreach</h1>
      <div className="tk-flex">
        <button className="tk-icon" onClick={() => { bump(n => n+1); api.refresh() }} title="Refresh" aria-label="Refresh">
          <RefreshCw size={17} />
        </button>
        {api.replyControl}
        {api.leadMode !== 'off' && <a className="tk-secondary" href="/tickets/leads"><FileSpreadsheet size={16} />Import XLSX</a>}
        {api.raw && <>
          <button className="tk-secondary" onClick={() => { setView('Raw contacts'); show({ kind: 'add' }) }}><Plus size={16} />Add contact</button>
          <button className="tk-primary" onClick={() => show({ kind: 'pick' })}><Plus size={17} />New ticket</button>
        </>}
      </div>
    </div>
    <div className="tk-tabs">
      {api.raw && <button aria-pressed={raw} onClick={() => setView('Raw contacts')}>Raw contacts<span>{count ?? '…'}</span></button>}
      {api.changeTemplate && <button aria-pressed={templates} onClick={() => setView('Templates')}>Templates<span>{b.library?.templates.length ?? '–'}</span></button>}
      {Object.entries(filters).map(([name, test]) => <button key={name} aria-pressed={view === name} onClick={() => { setView(name); setPage(0) }}>
        {name}
        <span>{base.filter(test).length}</span>
      </button>)}
    </div>
    {api.raw && <RawContacts api={api.raw} org={b.organization} members={b.members} canClient={b.canClient} active={raw}
      open={api.open} dialog={dialog} show={show} setCount={setCount} refresh={api.refresh} reload={reload} />}
    {templates && <Templates board={b} api={api} showRaw={template => {
      setView('Raw contacts')
      show({ kind: 'pick', template })
    }} />}
    {!raw && !templates && <section className="tk-panel">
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
          <span className="tk-grow"><b>{t.client.name}</b><small>{!t.client_id && 'Raw · '}{t.client.company || t.client.email || t.client.phone}</small></span>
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
        {b.tickets.length ? <button className="tk-text" onClick={reset}>Reset filters</button> : api.raw ? <button className="tk-text" onClick={() => setView('Raw contacts')}>View raw contacts</button> : <p>New conversations will appear here.</p>}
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
    </section>}
  </>
}

function Conversation({ board: b, api, save, busy, error }: PanelProps) {
  const d = b.selected!, t = d.ticket, c = t.client, closed = t.status === 'closed'
  const initial = b.canSend && b.library?.templates.find(item => item.id === api.templateId)
  const draft = initial ? personalize(initial,t) : undefined
  const [active, setActive] = useState(initial ? initial.id : '')
  const [signatureChoice, chooseSignature] = useState<SignatureChoice>(initial || {})
  const [includeSignature, include] = useState(true)
  const [previewMail, togglePreview] = useState(false)
  const signatures = b.library?.signatures || []
  const signatureHtml = includeSignature && b.library ? selectedSignature(signatureChoice,signatures) : ''
  const [dialog, show] = useState(''), [mode, setMode] = useState<'note' | 'send' | 'incoming' | 'call' | 'link'>(initial ? 'send' : 'note')
  const [bodies, setBodies] = useState<Record<string, string>>({ send: draft?.body || '' })
  const [subject, setSubject] = useState(draft?.subject || t.subject)
  const [key, setKey] = useState('')
  const [reviewAddress, setReviewAddress] = useState('')
  const body = bodies[mode] || ''
  const [review, setReview] = useState({ subject: '', body: '', signatureHtml: '' })
  const outgoing = mode === 'send' ? renderMail(body,signatureHtml) : null
  const badSignature = !!b.library && includeSignature && (!signatureHtml || signatureHtml.length > 24000 || !!outgoing?.invalid)
  const tooLong = mode === 'send' && ((outgoing?.text.length || 0) > 20000 || subject.length > 180)
  function applyTemplate(item: Template) {
    const next = personalize(item,t)
    chooseSignature(item)
    setActive(item.id)
    setSubject(next.subject)
    setBodies({ ...bodies, send: next.body })
  }
  const close = () => show('')
  const after = () => {
    setBodies({ ...bodies, [mode]: '' })
    if (mode === 'send') { setActive(''); setSubject(t.subject); chooseSignature({}); include(true); togglePreview(false); setReview({ subject: '', body: '', signatureHtml: '' }) }
    close()
  }
  const disabled = busy || !!t.pending_email_id
  const reason = !b.canSend ? 'Emails permission required.' : !validAddress(c.email) ? 'Add an email address to this contact first.' : d.blocked ? 'This contact has opted out.' : d.sequenceActive ? 'Pause the active offer sequence in Offers before emailing manually.' : ''
  const timeline = useRef<HTMLDivElement>(null)
  useEffect(() => { const el = timeline.current; if (el) el.scrollTop = 0 }, [t.id, d.events.length])
  const offer = d.offers.find(x => x.id === t.offer_id)
  const newestFirst = [...d.events].reverse()
  const latest = newestFirst.find(e => ['sent', 'incoming', 'link'].includes(e.kind))
  return <>
    <div className="tk-row tk-heading">
      <button className="tk-text" onClick={() => api.open()}><ArrowLeft size={16} />Outreach</button>
      <div className="tk-flex">
        <button className="tk-icon" title="Refresh conversation" aria-label="Refresh conversation" onClick={api.refresh}>
          <RefreshCw size={16} />
        </button>
        {api.replyControl}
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
          {newestFirst.map(e => {
            const message = ['note', 'link', 'sent', 'failed', 'incoming', 'call'].includes(e.kind)
            const label = short(who(b, e.actor_id))
            return message ? <article key={e.id} className={'tk-entry tk-' + e.kind}>
              <div className="tk-row">
                <b>{e.direction === 'inbound' || e.kind === 'incoming' ? c.name : label}</b>
                <small>{format(e.created_at)}</small>
              </div>
              <small>{e.kind === 'incoming' && !e.actor_id ? 'Email reply' : labels[e.kind]}{e.address ? ' · ' + e.address : ''}</small>
              {e.subject && <strong>{e.subject}</strong>}
              {e.sentHtml ? <SentMessage source={e.sentHtml} text={e.body} /> :
                e.kind === 'incoming' && !e.actor_id ? <ReplyBody text={e.body} /> : <p>{e.body}</p>}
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
              if (mode === 'send') {
                if (reason || tooLong || badSignature || !body.trim() || !subject.trim()) return
                setReview({ subject, body, signatureHtml })
                setKey(crypto.randomUUID()); setReviewAddress(c.email || ''); show('send')
              }
              else if (mode === 'link') void save({ kind: 'link', ref: String(new FormData(e.currentTarget).get('mail')) }, after)
              else void save({ kind: mode, body }, after)
            }}>
            <div className="tk-modes">
              {([['note', 'Note', MessageSquare], ['send', 'Email', Send], ['incoming', 'Log reply', Mail], ['call', 'Call', Phone], ['link', 'Link email', Inbox]] as const).map(([k, label, Icon]) =>
                (k === 'link' && !t.client_id) || (!b.canSend && (k === 'link' || k === 'send')) ? null : <button type="button" key={k} aria-pressed={k === mode} onClick={() => setMode(k)}><Icon size={14} />{label}</button>)}
            </div>
            {mode === 'link' ? <>{!d.emails.length ? <small>No unlinked emails in your GMS mailbox for this contact.</small> : <>
              <select name="mail" required aria-label="Choose a message">
                <option value="">Choose an email</option>
                {d.emails.map(m => <option key={m.id} value={m.id}>{m.sent_at ? format(m.sent_at) : ''} · {m.direction} · {m.subject}</option>)}
              </select>
              <small>The team will see this email in the ticket.</small></>}</> : <>
              {mode === 'send' && (reason ? <p className="tk-alert">{reason}</p> : <>
                <small>To · {c.email}{t.language && ' · ' + (t.language === 'BG' ? 'BG · Bulgarian' : 'INT · English')}</small>
                {b.library && <TemplatePicker library={b.library} ticket={t} active={active} apply={applyTemplate} dirty={!!body || subject !== t.subject} />}
                {b.library === null && <small>Personal templates are unavailable. You can still write an email.</small>}
                <input aria-label="Subject" required maxLength={180} value={subject} onChange={e => setSubject(e.target.value)} />
              </>)}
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
              {mode === 'send' && !reason && b.library && <>
                <div className="tk-row">
                  <label className="tk-include"><input type="checkbox" checked={includeSignature} onChange={e => include(e.target.checked)} />Include signature</label>
                  <button type="button" className="tk-secondary" aria-pressed={previewMail} onClick={() => togglePreview(!previewMail)}>{previewMail ? 'Hide preview' : 'Preview'}</button>
                </div>
                {includeSignature && <SignatureField signatures={signatures} choice={signatureChoice} change={chooseSignature} />}
                {badSignature && <small role="alert">Choose a valid signature or turn off Include signature for this email.</small>}
                {previewMail && <EmailPreview body={body} signatureHtml={signatureHtml} />}
                {tooLong && <p className="tk-alert" role="alert">Shorten the subject to 180 characters and the message with signature to 20,000.</p>}
              </>}
            </>}
            <div className="tk-row">
              <small>
                {mode === 'send' ? api.preview ? 'Simulation only' : 'One recipient only' : mode === 'incoming' ? 'Pauses linked offer follow-ups' : 'Visible to the team'}
              </small>
              <button disabled={busy || (mode === 'send' && (!!reason || tooLong || badSignature || !subject.trim())) || (mode === 'link' ? !d.emails.length : !body.trim())} className="tk-primary">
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
            {t.client_id && b.canClient && !api.preview && <a aria-label="Open client" href={'/clients/' + c.id}><ArrowUpRight size={18} /></a>}
          </div>
          <p>{c.email || 'No email address'}</p>
          {c.phone && <p>{c.phone}</p>}
          {!t.client_id ? <>
            <small>Raw contact · Outreach only</small>
            {b.canClient && <button className="tk-secondary" disabled={disabled || d.blocked || !validAddress(c.email)}
              onClick={() => show('promote')}>Add to Clients</button>}
          </> : api.showClient && <button className="tk-text" onClick={() => api.showClient?.(c.id)}>Open client</button>}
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
        {t.client_id && b.canOffer && <section>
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
    {dialog && <Popup wide={dialog === 'send'}
      title={({
        send: api.preview ? 'Simulate sending' : 'Review email',
        promote: 'Add to Clients',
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
          if (dialog === 'send') {
            if (disabled || reason || c.email !== reviewAddress) return
            void save({ kind: 'send', ...review, address: reviewAddress, key }, after)
          }
          if (dialog === 'promote') void save({ kind: 'promote', address: c.email! }, close)
          if (dialog === 'block') void save({ kind: d.blocked ? 'restore' : 'block', address: c.email! }, close)
          if (dialog === 'close') void save({ kind: 'status', status: 'closed', outcome: String(f.get('outcome')) }, close)
          if (dialog === 'remind') void save({ kind: 'remind', due: new Date(String(f.get('due'))).toISOString(), title: String(f.get('title')) }, close)
        }}>
        {dialog === 'send' && <><div className="tk-mail-subject"><small>To · {reviewAddress}</small><b>{review.subject}</b></div><EmailPreview body={review.body} signatureHtml={review.signatureHtml} />
          {c.email !== reviewAddress && (
            <p className="tk-alert" role="alert">The recipient email changed. Cancel and review the new address before sending.</p>
          )}
          {(latest?.kind === 'sent' || latest?.direction === 'outbound') && <p className="tk-alert">The last message was sent by your team.</p>}
          {!t.client_id && <label className="tk-check"><input type="checkbox" required />I checked the recipient and eligibility for outreach.</label>}
          {api.preview && <small>Demo only. No email will leave this browser.</small>}</>}
        {dialog === 'promote' && <>
          <p>Move <b>{c.name}</b> ({c.email}) to Clients as <b>Presales</b>?</p>
          <small>The ticket and its history will follow. If one profile already matches this email, we will link it and keep its current type. No email will be sent.</small>
        </>}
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
function ReplyBody({ text }: { text: string }) {
  const quoted = text.search(/\n(?:On [^\n]{1,400}wrote:|На [^\n]{1,400}(?:написа|пише):|> ?|-----Original Message-----)/i)
  if (quoted <= 0) return <p>{text}</p>
  return <><p>{text.slice(0,quoted).trimEnd()}</p>
    <details className="tk-quoted"><summary>Quoted message</summary><p>{text.slice(quoted).trim()}</p></details>
  </>
}

export function Desk({ board, api }: { board: Board; api: TicketApi }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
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
      if (!result.ok) { setError(result.message); api.refresh(); return }
      done?.()
      api.refresh()
      setNotice(command.kind === 'send' ? (api.preview ? 'Email simulated' : 'Email sent') : 'Saved')
    } catch { setError('Could not confirm the change. Refresh before trying again.') }
    finally { lock.current = false; setBusy(false) }
  }
  const props = { board, api, save, busy, error }
  return <div className="tk" aria-busy={busy}>
    {notice && <div role="status" className="tk-notice"><Check size={16} />{notice}</div>}
    {board.selected ? <Conversation key={board.selected.ticket.id} {...props} /> : <Queue board={board} api={api} />}
  </div>
}
