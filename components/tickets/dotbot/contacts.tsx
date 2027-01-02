'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Inbox, Pencil, RotateCcw, Search, Star, Ticket, Trash2, UserPlus } from 'lucide-react'
import { outreachLanguage, type Language, type Member } from '@/lib/tickets/model'
import { columns, type SavedLead } from '@/lib/tickets/dotbot/leads'
import { SourceFilter } from './source-filter'
import { Avatar, Popup } from '../parts'

export type RawApi = Pick<typeof import('@/app/actions/dotbot'), 'listLeads' | 'startLead' | 'manageRaw'>
type ChosenTemplate = { id: string; name: string; language: Language }
export type RawDialog = null | { kind: 'add' } | { kind: 'pick'; template?: ChosenTemplate } |
  { kind: 'ticket'; row: SavedLead; template?: ChosenTemplate } |
  { kind: 'edit' | 'delete' | 'restore' | 'promote' | 'details'; row: SavedLead }
type Props = {
  api: RawApi; org: string; members: Member[]; canClient: boolean; active: boolean; open: (id: string, template?: string) => void
  dialog: RawDialog; show: (dialog: RawDialog) => void; setCount: (n: number) => void
  refresh: () => void; reload: number
}
const filters = {
  all: 'All raw contacts', bookmarked: 'Bookmarked', new: 'No ticket', open: 'Open ticket', email: 'With email',
  missing: 'No email', clients: 'Moved to Clients', deleted: 'Deleted'
}
const titles = {
  add: 'Add raw contact', pick: 'New ticket', edit: 'Edit contact', delete: 'Delete contact',
  promote: 'Convert to Presales', restore: 'Restore contact', ticket: 'New ticket', details: 'Contact details'
}
const label = (r: SavedLead) => r.contact_name || r.company_or_project || r.business_email || 'Raw contact'
const size = 25

function useContacts({ api, org }: Props, filter: string, search: string, reload: number, source = '') {
  const [page, setPage] = useState(0)
  const [result, set] = useState<{ rows: SavedLead[]; total: number; sources?: string[] }>({ rows: [], total: 0 })
  const [loading, pending] = useState(true)
  const [error, fail] = useState('')
  useEffect(() => {
    let cancelled = false
    pending(true)
    fail('')
    const handle = setTimeout(async () => {
      try {
        const response = await api.listLeads(org, search.trim(), page, filter, source)
        if (cancelled) return
        if (!response.ok) { fail(response.message); set({ rows: [], total: 0 }) }
        else if (page && !response.rows.length) setPage(0)
        else set(response)
      } catch {
        if (!cancelled) { fail('Unable to load contacts. Refresh to try again.'); set({ rows: [], total: 0 }) }
      } finally { if (!cancelled) pending(false) }
    }, search ? 180 : 0)
    return () => { cancelled = true; clearTimeout(handle) }
  }, [api.listLeads, org, filter, search, page, reload, source])
  const pages = Math.ceil(result.total / size)
  const pager = pages > 1 && <div className="tk-flex">
    <button className="tk-icon" type="button" disabled={!page || loading} aria-label="Previous contacts" onClick={() => setPage(page-1)}><ChevronLeft size={16} /></button>
    <small>{page + 1} / {pages}</small>
    <button className="tk-icon" type="button" disabled={page+1 >= pages || loading} aria-label="Next contacts" onClick={() => setPage(page+1)}><ChevronRight size={16} /></button>
  </div>
  function setBookmark(id: string, bookmarked: boolean) {
    set(prev => ({ ...prev, rows: prev.rows.map(r => r.id === id ? { ...r, bookmarked } : r) }))
  }
  return { ...result, setBookmark, loading, error, pager, first: () => setPage(0) }
}

function Picker({ props, template }: { props: Props; template?: ChosenTemplate }) {
  const [search, setSearch] = useState('')
  const list = useContacts(props, 'eligible', search, props.reload)
  return <div className="tk-form">
    {template && <small>Template · {template.language} · {template.name}</small>}
    <label>Raw contact<input maxLength={254} placeholder="Search name, company, phone or email" value={search}
      onChange={e => { setSearch(e.target.value); list.first() }} /></label>
    <div className="tk-results">
      {list.loading ? 'Searching…' : list.error || (list.rows.length ? list.rows.map(r =>
        <button key={r.id} onClick={() => props.show({ kind: 'ticket', row: r, template })}>
          <Avatar name={label(r)} /><span><b>{label(r)}</b><small>{outreachLanguage(r)} · {r.business_email || r.business_phone || 'No email'}</small></span>
        </button>) : 'No eligible raw contacts found.')}
    </div>
    {list.pager}
    <small>Only raw contacts without a ticket are available. Clients and opted-out addresses are excluded.</small>
    <button className="tk-text" onClick={() => props.show({ kind: 'add' })}><UserPlus size={16} />Add raw contact</button>
  </div>
}

function ContactForm({ props, dialog, done }: {
  props: Props; dialog: NonNullable<RawDialog>; done: (id: string) => void
}) {
  const { kind } = dialog
  const row = 'row' in dialog ? dialog.row : undefined
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const close = () => { if (!lock.current) props.show(null) }
  async function submit(data: FormData) {
    if (lock.current || kind === 'pick' || kind === 'details') return
    const get = (key: string) => String(data.get(key) || '').trim()
    lock.current = true
    setBusy(true)
    fail('')
    try {
      if (kind === 'ticket' && row) {
        const res = await props.api.startLead(props.org, row.id, row.revision, get('subject'), get('service'), get('email'))
        if (!res.ok) fail(res.message)
        else { props.show(null); props.open(res.ticket, dialog.template?.id) }
      } else if (kind !== 'ticket') {
        const res = await props.api.manageRaw(props.org, row?.id ?? null, row?.revision ?? null,
          kind === 'add' || kind === 'edit' ? { kind, name: get('name'), company: get('company'), email: get('email'),
            phone: get('phone'), website: get('website'), need: get('need'), notes: get('notes') } :
          kind === 'promote' ? { kind, email: row!.business_email } : { kind })
        if (!res.ok) fail(res.message)
        else done(res.id)
      }
    } catch { fail('Could not confirm the change. Refresh the list before trying again.') }
    finally { lock.current = false; setBusy(false) }
  }
  const editing = kind === 'add' || kind === 'edit'
  return <Popup title={kind === 'promote' && row?.known ? 'Link to Clients' : titles[kind]} close={close}>
    {kind === 'pick' ? <Picker props={props} template={dialog.template} /> : kind === 'details' && row ?
      <dl className="tk-raw-details">
        <div><dt>Language</dt><dd>{outreachLanguage(row) === 'BG' ? 'BG · Bulgarian' : 'INT · English'}</dd></div>
        {row.contact_name && <div><dt>Name</dt><dd>{row.contact_name}</dd></div>}
        {columns.filter(k => row[k]).map(k => <div key={k}><dt>{k.replaceAll('_',' ')}</dt><dd>{row[k]}</dd></div>)}
      </dl> : <form className="tk-form" onSubmit={e => { e.preventDefault(); void submit(new FormData(e.currentTarget)) }}>
        {!editing && row && <div className="tk-selected"><Avatar name={label(row)} />
          <div className="tk-grow"><b>{label(row)}</b><small>{row.business_email || row.business_phone}</small></div>
        </div>}
        {editing && <>
          <div className="tk-pair">
            <label>Name<input name="name" maxLength={160} defaultValue={row?.contact_name} /></label>
            <label>Company or project<input name="company" maxLength={500} defaultValue={row?.company_or_project} /></label>
          </div>
          <div className="tk-pair">
            <label>Email<input name="email" type="email" maxLength={254} readOnly={!!row?.ticket_id || row?.blocked} defaultValue={row?.business_email} /></label>
            <label>Phone<input name="phone" type="tel" maxLength={80} defaultValue={row?.business_phone} /></label>
          </div>
          {(row?.ticket_id || row?.blocked) && <small>The email is locked to preserve ticket history and opt-outs.</small>}
          <label>Website<input name="website" maxLength={2048} defaultValue={row?.official_website} /></label>
          <label>Service needed<textarea rows={2} name="need" maxLength={4000} defaultValue={row?.need} /></label>
          <label>Notes<textarea rows={3} name="notes" maxLength={8000} defaultValue={row?.notes} /></label>
        </>}
        {kind === 'ticket' && row && <>
          {dialog.template && <small>Draft · {dialog.template.language} · {dialog.template.name}</small>}
          {row.business_email ? <input type="hidden" name="email" value={row.business_email} /> :
            <label>Email<input name="email" type="email" maxLength={254} required /></label>}
          <label>Subject<input name="subject" required maxLength={180} defaultValue={(row.need || label(row)).replace(/\s+/g,' ').slice(0,180)} /></label>
          <label>Service<input name="service" maxLength={90} required placeholder="e.g. Hosting" /></label>
          <small>Assigned to you. Creating a ticket does not send an email.</small>
        </>}
        {kind === 'delete' && <p>This removes the contact from Raw contacts. You can restore it under Deleted. Existing tickets and their history stay available.</p>}
        {kind === 'restore' && <p>Return this contact to the Raw contacts list?</p>}
        {kind === 'promote' && <p>{row?.known ? 'Link to the existing profile in Clients and keep its current type.' :
          'Add this contact to Clients as Presales. An existing profile will keep its current type.'} {row?.ticket_id ? 'The ticket and its history will stay linked.' : 'No ticket will be created.'}</p>}
        {error && <p className="tk-alert" role="alert">{error}</p>}
        <div className="tk-row"><button type="button" className="tk-secondary" onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className={kind === 'delete' ? 'tk-primary tk-remove' : 'tk-primary'} disabled={busy}>
            {busy ? 'Saving…' : editing ? 'Save contact' : kind === 'ticket' ? 'Create ticket' : kind === 'promote' ? 'Confirm' : titles[kind]}
          </button>
        </div>
      </form>}
  </Popup>
}

export function RawContacts(props: Props) {
  const { active, dialog, show, canClient, open, refresh, setCount } = props
  const [source, setSource] = useState('')
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [revision, bump] = useState(0)
  const [saving, setSaving] = useState<{ id: string; language: Language }>()
  const [notice, setNotice] = useState<{ text: string; client?: string }>()
  const list = useContacts(props, filter, search, props.reload + revision, source)
  const reset = () => { setSearch(''); setSource(''); setFilter('all'); list.first() }
  useEffect(() => {
    if (!list.loading && !list.error && !search && !source && filter === 'all') setCount(list.total)
  }, [list.loading, list.error, list.total, filter, search, source, setCount])
  useEffect(() => {
    if (!notice) return
    const handle = setTimeout(() => setNotice(undefined), 6500)
    return () => clearTimeout(handle)
  }, [notice])
  const [assigning, setAssigning] = useState<string>()
  async function assign(row: SavedLead, assigned: string | null) {
    if (assigning || row.assigned_to === assigned) return
    setAssigning(row.id)
    try {
      const result = await props.api.manageRaw(props.org, row.id, row.revision, {
        kind: 'assign', assigned, ticket: row.ticket_id, version: row.ticket_version
      })
      if (!result.ok) setNotice({ text: result.message })
      else if (row.ticket_id) refresh()
    } catch { setNotice({ text: 'Could not confirm the assignee. Check the refreshed list.' }) }
    finally { setAssigning(undefined); bump(n => n + 1) }
  }
  const [marking, setMarking] = useState<string>()
  async function toggleBookmark(row: SavedLead) {
    if (marking) return
    const value = !row.bookmarked
    setMarking(row.id)
    try {
      const result = await props.api.manageRaw(props.org, row.id, row.revision, { kind: 'bookmark', value })
      if (!result.ok) {
        setNotice({ text: result.message })
        bump(n => n + 1)
      } else if (filter === 'bookmarked' && !value) {
        bump(n => n + 1)
      } else {
        list.setBookmark(row.id, value)
      }
    } catch {
      setNotice({ text: 'Could not confirm the bookmark. Check the refreshed list.' })
      bump(n => n + 1)
    } finally { setMarking(undefined) }
  }
  async function changeLanguage(row: SavedLead, language: Language) {
    if (saving || language === outreachLanguage(row)) return
    setSaving({ id: row.id, language })
    try {
      const result = await props.api.manageRaw(props.org, row.id, row.revision, { kind: 'language', language })
      setNotice({ text: result.ok ? label(row) + ' · ' + (language === 'BG' ? 'Bulgarian' : 'English') : result.message })
      if (result.ok) refresh()
    } catch { setNotice({ text: 'Could not confirm the language. Check the refreshed list.' }) }
    finally { setSaving(undefined); bump(n => n + 1) }
  }
  function done(id: string) {
    const kind = dialog?.kind
    show(null)
    if (kind === 'add' || kind === 'restore' || kind === 'promote' || kind === 'delete') reset()
    if (kind === 'promote') setNotice({ text: 'Contact added to Clients', client: id })
    else setNotice({ text: kind === 'delete' ? 'Contact moved to Deleted' : kind === 'restore' ? 'Contact restored' : 'Contact saved' })
    bump(n => n + 1)
    refresh()
  }
  return <>
    {notice && <div role="status" className="tk-notice">{notice.text}
      {notice.client && <a className="underline" href={'/clients/'+notice.client}>Open client</a>}
    </div>}
    {dialog && <ContactForm key={dialog.kind} props={props} dialog={dialog} done={done} />}
    {active && <section className="tk-panel" aria-label="Raw contacts" aria-busy={list.loading}>
      <div className="tk-tools">
        <label className="tk-search"><Search size={16} />
          <input aria-label="Search raw contacts" maxLength={254} placeholder="Search name, company, phone or email"
            value={search} onChange={e => { setSearch(e.target.value); list.first() }} />
        </label>
        <SourceFilter sources={list.sources} value={source} onChange={value => { setSource(value); list.first() }} />
        <select aria-label="Filter contacts" value={filter} onChange={e => { setFilter(e.target.value); list.first() }}>
          {Object.entries(filters).map(([v,name]) => <option key={v} value={v}>{name}</option>)}
        </select>
      </div>
      <div className="tk-raw-grid tk-grid-header"><span>Contact</span><span>Company & phone</span>
        <span>Source</span><span>Status</span><span>Assignee</span><span>Language & actions</span></div>
      {list.error ? <p role="alert" className="tk-alert">{list.error}</p> : list.loading ?
        <div className="tk-empty">Loading contacts…</div> : list.rows.length ? list.rows.map(r => {
          const owner = props.members.find(m => m.id === r.assigned_to)?.label
          const shortName = owner ? Array.from(owner.split('@')[0]).slice(0, 10).join('') : r.assigned_to ? 'Reassign' : ''
          const reason = r.blocked ? 'Opted out' : r.known ? 'Already in Clients' : ''
          const status = r.client_id ? 'In Clients' : r.removed ? 'Deleted' : reason || (r.ticket_id ? 'Has ticket' : 'No ticket')
          const promote = !canClient ? 'Clients access required' : r.blocked ? 'Opted out' : !r.business_email ? 'Add an email first' : ''
          return <div key={r.id} className="tk-raw-grid tk-record">
            <div className="tk-flex tk-raw-person">
              {!r.removed && !r.client_id && <button type="button" className="tk-bookmark"
                aria-label={'Bookmark ' + label(r)} aria-pressed={!!r.bookmarked}
                title={r.bookmarked ? 'Remove team bookmark' : 'Bookmark for the team'}
                disabled={!!marking} aria-busy={marking === r.id} onClick={() => void toggleBookmark(r)}>
                <Star size={18} aria-hidden="true" fill={r.bookmarked ? 'currentColor' : 'none'} />
              </button>}
              <button type="button" className="tk-person" onClick={() => show({ kind: 'details', row: r })} title="View contact details">
                <Avatar name={label(r)} /><span className="tk-grow"><b>{label(r)}</b><small>{r.business_email || 'No email'}</small></span>
              </button>
            </div>
            <div className="tk-raw-company"><b>{r.company_or_project || '—'}</b><small>{r.business_phone || '—'}</small></div>
            <div className="tk-raw-source"><b>{r.source_platform || r.source}</b><small>{r.market || r.reported_date_sofia}</small></div>
            <div className="tk-raw-status"><span className={'tk-state ' + (r.blocked ? 'is-action' : r.ticket_id || r.client_id ? 'is-closed' : '')}>
              <i />{status}</span></div>
            <div className="tk-raw-assignee">
              {r.removed || r.client_id || r.ticket_closed ? <span title={owner}>{shortName || '—'}</span> :
                <label className="tk-assignee-control" title={owner || 'Assign a teammate'}>
                  <span aria-hidden="true">{assigning === r.id ? 'Saving…' : shortName || 'Assign'}</span>
                  <ChevronDown size={13} aria-hidden="true" />
                  <select aria-label={'Assignee for ' + label(r)} value={r.assigned_to || ''} disabled={!!assigning}
                    onChange={event => void assign(r, event.target.value || null)}>
                    <option value="" disabled={!!r.ticket_id}>Unassigned</option>
                    {r.assigned_to && !owner && <option value={r.assigned_to} disabled>Reassign</option>}
                    {props.members.map(m => <option value={m.id} key={m.id}>{m.label}</option>)}
                  </select>
                </label>}
            </div>
            <div className="tk-flex tk-raw-actions">
              {r.removed ? <button className="tk-secondary" onClick={() => show({ kind: 'restore', row: r })}><RotateCcw size={15} />Restore</button> :
                r.client_id ? <>
                  {r.ticket_id && <button className="tk-secondary" onClick={() => open(r.ticket_id!)}>View ticket</button>}
                  {canClient && <a className="tk-secondary" href={'/clients/'+r.client_id}>Open client</a>}
                </> : <>
                  <select className="tk-language" aria-label={'Language for ' + label(r)} title="BG · Bulgarian / INT · English"
                    value={saving?.id === r.id ? saving.language : outreachLanguage(r)} disabled={!!saving}
                    onChange={e => void changeLanguage(r, e.target.value as Language)}>
                    <option value="BG">BG</option><option value="INT">INT</option>
                  </select>
                  <button className="tk-icon" title="Edit contact" aria-label={'Edit ' + label(r)} onClick={() => show({ kind: 'edit', row: r })}><Pencil size={15} /></button>
                  <button className="tk-icon tk-trash" title="Delete contact" aria-label={'Delete ' + label(r)} onClick={() => show({ kind: 'delete', row: r })}><Trash2 size={15} /></button>
                  <button className="tk-secondary" disabled={!r.ticket_id && !!reason} title={r.ticket_id ? 'View ticket' : reason || 'New ticket'}
                    onClick={() => r.ticket_id ? open(r.ticket_id) : show({ kind: 'ticket', row: r })}><Ticket size={15} />{r.ticket_id ? 'View ticket' : 'New ticket'}</button>
                  <button className="tk-secondary tk-convert" disabled={!!promote} title={promote || 'Convert to Presales'}
                    onClick={() => show({ kind: 'promote', row: r })}><UserPlus size={15} />{r.known ? 'Link to Clients' : 'Convert to Presales'}</button>
                </>}
            </div>
          </div>
        }) : <div className="tk-empty">
          <Inbox size={29} /><h2>{search || source || filter !== 'all' ? 'No matching contacts' : 'No raw contacts yet'}</h2>
          {search || source || filter !== 'all' ? <button className="tk-text" onClick={reset}>Reset filters</button> :
            <button className="tk-text" onClick={() => show({ kind: 'add' })}>Add your first contact</button>}
        </div>}
      <footer className="tk-row"><small>{list.total} {list.total === 1 ? 'contact' : 'contacts'} · Select a name for details</small>{list.pager}</footer>
    </section>}
  </>
}
