'use client'

import { useRef, useState } from 'react'
import { FileText, LockKeyhole, Mail, Pencil, Plus, Trash2 } from 'lucide-react'
import type { Board, Language, Ticket } from '@/lib/tickets/model'
import { matches, validAddress } from '@/lib/tickets/model'
import { checkDraft, templateLimit, tokens, type Draft, type Library, type Template, type TemplateChange } from '@/lib/tickets/templates'
import { PreviewButton, SignatureField, TemplatePreview } from './signature'
import { Popup } from './parts'
import type { TicketApi } from './desk'

const languages = { BG: 'Bulgarian', INT: 'English' }
type Dialog = { kind: 'add' } | { kind: 'edit' | 'delete' | 'use' | 'preview'; item: Template }
type Props = { board: Board; api: TicketApi; showRaw: (item: Template) => void }

function TemplateForm({ dialog, close, save, library }: {
  library: Library
  dialog: Dialog
  close: () => void
  save: (change: TemplateChange) => Promise<void>
}) {
  const item = 'item' in dialog ? dialog.item : undefined
  const [draft, set] = useState<Draft>(item ?? { name: '', language: 'BG', subject: '', body: '{{greeting}}\n\n' })
  const [preview, showPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const message = useRef<HTMLTextAreaElement>(null)
  const subject = useRef<HTMLInputElement>(null)
  const field = useRef<'body' | 'subject'>('body')
  const deleting = dialog.kind === 'delete'
  const cancel = () => { if (!busy) close() }
  function insert(token: string) {
    const key = field.current
    const el = key === 'body' ? message.current : subject.current
    if (!el) return
    const text = '{{' + token + '}}'
    const start = el.selectionStart ?? el.value.length
    const next = el.value.slice(0,start) + text + el.value.slice(el.selectionEnd ?? start)
    if (next.length > el.maxLength) return
    set({ ...draft, [key]: next })
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + text.length, start + text.length) })
  }
  async function submit() {
    if (busy) return
    const error = !deleting && checkDraft(draft)
    if (error) { fail(error); return }
    setBusy(true)
    fail('')
    try {
      await save(!item ? { kind: 'add', draft } : deleting ? { kind: 'delete', id: item.id, revision: item.revision } :
        { kind: 'edit', id: item.id, revision: item.revision, draft })
      close()
    } catch (e) { fail(e instanceof Error ? e.message : 'Refresh and try again.') }
    finally { setBusy(false) }
  }
  return <Popup wide={!deleting} title={deleting ? 'Delete template' : item ? 'Edit template' : 'New template'} close={cancel}>
    <form className="tk-form tk-template-form" onSubmit={e => { e.preventDefault(); void submit() }}>
      {deleting ? <p>Delete “{item?.name}” from your profile? Sent emails will stay in their tickets.</p> : <>
        <div className="tk-pair">
          <label>Template name<input autoFocus required maxLength={80} value={draft.name} placeholder="First contact"
            onChange={e => set({ ...draft, name: e.target.value })} /></label>
          <label>Language<select value={draft.language} onChange={e => set({ ...draft, language: e.target.value as Language })}>
            <option value="BG">BG · Bulgarian</option><option value="INT">INT · English</option>
          </select></label>
        </div>
        <label>Subject<input ref={subject} required maxLength={180} value={draft.subject} onFocus={() => field.current = 'subject'}
          onChange={e => set({ ...draft, subject: e.target.value })} /></label>
        <label>Message<textarea ref={message} rows={8} required maxLength={20000} value={draft.body} onFocus={() => field.current = 'body'}
          onChange={e => set({ ...draft, body: e.target.value })} /></label>
        <div>
          <div className="tk-flex tk-tokens">{tokens.map(token => <button key={token} type="button" className="tk-secondary"
            onClick={() => insert(token)}>{'{{' + token + '}}'}</button>)}</div>
          <small>Greeting includes the contact’s name when available.</small>
        </div>
        <div><b>Sender signature</b>
          <SignatureField signatures={library.signatures} choice={draft} change={choice => set({ ...draft, ...choice })} />
        </div>
        {preview && <TemplatePreview draft={draft} signatures={library.signatures} />}
      </>}
      {error && <p className="tk-alert" role="alert">{error}</p>}
      <div className="tk-row"><button type="button" disabled={busy} className="tk-secondary" onClick={cancel}>Cancel</button>
        {!deleting && <button type="button" className="tk-secondary" onClick={() => showPreview(!preview)}>{preview ? 'Hide preview' : 'Preview'}</button>}
        <button disabled={busy} className={deleting ? 'tk-primary tk-remove' : 'tk-primary'}>
          {busy ? 'Saving…' : deleting ? 'Delete template' : 'Save template'}
        </button>
      </div>
    </form>
  </Popup>
}

function PickTicket({ item, board, api, showRaw, close }: Props & { item: Template; close: () => void }) {
  const [query, search] = useState('')
  const tickets = board.tickets.filter(t => t.status !== 'closed' && !t.pending_email_id && validAddress(t.client.email) && matches(t,query))
    .sort((a,b) => Number(b.language === item.language) - Number(a.language === item.language))
  return <Popup wide title={item.name} close={close}>
    <div className="tk-form">
      <div className="tk-mail-subject"><small>{item.language} · {languages[item.language]}</small><b>{item.subject}</b></div>
      <label>Choose an open ticket<input value={query} onChange={e => search(e.target.value)} placeholder="Search contacts or tickets" /></label>
      <div className="tk-results">{tickets.length ? tickets.map(t =>
        <button key={t.id} onClick={() => api.open(t.id, item.id)}>
          <span><b>{t.client.name} · #{t.number}</b><small>{t.language && t.language + ' · '}{t.client.email} · {t.subject}</small></span>
        </button>) : 'No matching open tickets.'}</div>
      <small>Opening a draft does not send an email. You can edit and review it in the ticket.</small>
      <button className="tk-text" onClick={() => showRaw(item)}><Plus size={15} />New ticket from Raw contacts</button>
    </div>
  </Popup>
}

export function Templates(props: Props) {
  const { board, api } = props
  const [dialog, show] = useState<Dialog | null>(null)
  const [filter, setFilter] = useState('all')
  const close = () => show(null)
  const profile = board.members.find(m => m.id === board.me)?.label
  if (!board.library || !api.changeTemplate) return <p className="tk-alert" role="alert">Could not load your templates. Refresh Outreach to retry.</p>
  const { templates } = board.library
  const items = templates.filter(t => filter === 'all' || t.language === filter)
  const full = templates.length >= templateLimit
  async function save(change: TemplateChange) {
    const result = await api.changeTemplate!(board.organization,board.me,change)
    if (!result.ok) throw new Error(result.message)
    setFilter('all')
    api.refresh()
  }
  return <section className="tk-panel" aria-label="My templates">
    <div className="tk-row tk-library-head">
      <div><h2>My templates · {templates.length} / {templateLimit}</h2>
        <small className="tk-private"><LockKeyhole size={13} />Private to {profile || 'your profile'}</small></div>
      <div className="tk-flex">
        <select aria-label="Filter template language" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">All languages</option><option value="BG">BG · Bulgarian</option><option value="INT">INT · English</option>
        </select>
        <button className="tk-primary" disabled={full} onClick={() => show({ kind: 'add' })}><Plus size={16} />New template</button>
      </div>
    </div>
    {!items.length && <div className="tk-empty"><FileText size={28} /><h2>{templates.length ? 'No templates in this language' : 'Create your first template'}</h2>
      <small>Save a subject and message, then personalize them in a ticket.</small></div>}
    {items.map(item => <article key={item.id} className="tk-record tk-template-row">
      <span className="tk-lang-tag" title={languages[item.language]}>{item.language}</span>
      <div className="tk-grow"><b>{item.name}</b><small>{item.subject}</small></div>
      <div className="tk-flex">
        <PreviewButton onClick={() => show({ kind: 'preview', item })} />
        <button className="tk-icon" aria-label={'Edit ' + item.name} title="Edit template" onClick={() => show({ kind: 'edit', item })}><Pencil size={15} /></button>
        <button className="tk-icon" aria-label={'Delete ' + item.name} title="Delete template" onClick={() => show({ kind: 'delete', item })}><Trash2 size={15} /></button>
        {board.canSend && <button className="tk-secondary" onClick={() => show({ kind: 'use', item })}><Mail size={15} />Use in ticket</button>}
      </div>
    </article>)}
    <footer><small>{full ? 'Limit reached. Edit or delete a template to make room.' : 'Up to five private templates across both languages.'}</small></footer>
    {dialog && (dialog.kind === 'preview' ? <Popup wide title={'Preview · ' + dialog.item.name} close={close}>
      <TemplatePreview draft={dialog.item} signatures={board.library.signatures} />
    </Popup> : dialog.kind === 'use' ? <PickTicket {...props} item={dialog.item} close={close} /> :
      <TemplateForm library={board.library} dialog={dialog} save={save} close={close} />)}
  </section>
}

export function TemplatePicker({ library, ticket, active, apply, dirty }: {
  library: Library; ticket: Ticket; active: string; apply: (template: Template) => void; dirty: boolean
}) {
  const [id, select] = useState(active)
  const [confirm, ask] = useState(false)
  const items = [...library.templates].sort((a,b) => Number(b.language === ticket.language) - Number(a.language === ticket.language))
  const item = items.find(t => t.id === id)
  const current = items.find(t => t.id === active)
  if (!items.length) return <small>Create private templates in Outreach → Templates.</small>
  return <>
    <div className="tk-flex tk-apply">
      <select aria-label="Template name" value={id} onChange={e => { select(e.target.value); ask(false) }}>
        <option value="">Choose a template</option>
        {items.map(t => <option key={t.id} value={t.id}>{t.language} · {t.name}</option>)}
      </select>
      <button type="button" className="tk-secondary" disabled={!item}
        onClick={() => { if (item) { if (dirty) ask(true); else apply(item) } }}>Apply template</button>
    </div>
    {ticket.language && current && current.language !== ticket.language &&
      <small role="status" className="tk-alert">This draft uses a {languages[current.language]} template. The contact prefers {languages[ticket.language]}.</small>}
    {confirm && item && <Popup title="Replace email draft?" close={() => ask(false)}>
      <p>Applying “{item.name}” replaces your subject and message. The template’s signature will be selected.</p>
      <div className="tk-row"><button className="tk-secondary" type="button" onClick={() => ask(false)}>Cancel</button>
        <button type="button" className="tk-primary" onClick={() => { apply(item); ask(false) }}>Replace draft</button></div>
    </Popup>}
  </>
}
