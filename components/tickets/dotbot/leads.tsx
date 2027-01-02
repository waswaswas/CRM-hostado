'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, FileSpreadsheet, Inbox, Lock, RefreshCw, Search, Upload, X } from 'lucide-react'
import { batches, columns, headerIndex, mapping, preview, sample, type Lead, type SavedLead } from '@/lib/tickets/dotbot/leads'
import { readWorkbook, maxBytes, type Sheet } from '@/lib/tickets/dotbot/workbook'
import { SourceFilter } from './source-filter'
import '../tickets.css'
import './leads.css'

type Api = Pick<typeof import('@/app/actions/dotbot'), 'listLeads' | 'startLead' | 'saveLeads'>
type Props = { org: string; api?: Api; demo?: (ticket?: string) => void }
type Book = { file: string; sheets: Sheet[]; sample: boolean }
type Item = { lead: Lead; reason: string; saved?: SavedLead }
const filters = { all: 'All raw contacts', bookmarked: 'Bookmarked', email: 'With email', missing: 'No email', open: 'Open ticket', clients: 'Moved to Clients' }

function ImportFile({ onRead }: { onRead: (book: Book) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function load(file?: File) {
    if (!file || busy) return
    setBusy(true)
    setError('')
    try {
      if (!/\.xlsx$/i.test(file.name) || file.size > maxBytes) throw Error('Choose an .xlsx export up to 10 MB.')
      const sheets = await readWorkbook(await file.arrayBuffer())
      onRead({ file: file.name.trim(), sheets, sample: false })
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not open this file.') }
    finally { setBusy(false) }
  }
  return <section className="tk-panel rc-picker">
    <div className="rc-drop" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault()
      if (e.dataTransfer.files.length === 1) void load(e.dataTransfer.files[0])
      else setError('Choose one file at a time.')
    }}>
      <FileSpreadsheet size={34} />
      <h2>{busy ? 'Reading workbook…' : 'Drop a Dotbot workbook here'}</h2>
      <p>Hostado_Leads · XLSX up to 10 MB · 17 named columns</p>
      <input hidden ref={input} type="file" accept=".xlsx" aria-label="Dotbot workbook"
        onChange={e => { void load(e.target.files?.[0]); e.target.value = '' }} />
      <div className="tk-flex">
        <button className="tk-primary" disabled={busy} onClick={() => input.current?.click()}><Upload size={15} />Choose file</button>
        <button className="tk-secondary" disabled={busy} onClick={() => onRead({ file: 'Sample.xlsx', sheets: [sample], sample: true })}>Try sample</button>
      </div>
      {error && <p role="alert" className="tk-alert">{error}</p>}
    </div>
    <div className="rc-guide">
      <h2>From project to conversation</h2>
      <p><b>1 · Review the export</b><small>Check the source, contact details and deadline. Projects without an email can stay in Raw contacts.</small></p>
      <p><b>2 · Open a ticket</b><small>Choose one address. Check the recipient and review each message before sending.</small></p>
      <p><b>3 · Add to Clients</b><small>Move a qualified contact to Presales when you decide. The conversation stays together.</small></p>
    </div>
  </section>
}

function Row({ item, start }: { item: Item; start?: (row: SavedLead) => void }) {
  const { lead: l, reason, saved } = item
  const label = reason || (saved?.blocked ? 'Opted out' : saved?.client_id ? 'In Clients' :
    saved?.ticket_id ? 'Ticket' : l.business_email ? 'With email' : 'No email')
  const color = reason || saved?.blocked ? 'is-action' : l.business_email ? 'is-closed' : 'is-waiting'
  return <details className="rc-row">
    <summary className="rc-grid">
      <span><b>{l.company_or_project || 'Row ' + l.row}</b><small>{l.business_email || 'No email on file'}</small></span>
      <span>{l.source_platform || saved?.source || '—'}<small>{[l.market, l.grade, l.score].filter(Boolean).join(' · ')}</small></span>
      <span>{l.status?.replaceAll('_', ' ') || '—'}<small>{[l.deadline_date, l.deadline_time_sofia].filter(Boolean).join(' ') || 'No deadline'}</small></span>
      <span className={'tk-state ' + color}>{label}</span>
      <ChevronDown size={16} />
    </summary>
    <div className="rc-detail">
      <p className="tk-row"><small>{saved ? saved.filename || saved.source : 'Preview'}{l.row ? ' · Row ' + l.row : ''}</small>
        {saved && start && ((!saved.blocked && !saved.known && !saved.client_id) || saved.ticket_id) && <button className="tk-primary" onClick={() => start(saved)}>
          {saved.ticket_id ? 'View ticket' : 'Create outreach ticket'}<ArrowUpRight size={15} />
        </button>}
      </p>
      <dl>{columns.map(key => <div key={key} className={['notes','need','source_url'].includes(key) ? 'rc-wide' : ''}>
        <dt>{key.replaceAll('_', ' ')}</dt><dd>{l[key] || '—'}</dd>
      </div>)}</dl>
    </div>
  </details>
}

export function Leads({ org, api, demo }: Props) {
  const [reading, setReading] = useState(!api || !demo), [book, setBook] = useState<Book>()
  const [tab, setTab] = useState(0), [header, setHeader] = useState(0)
  const [search, setSearch] = useState(''), [filter, setFilter] = useState('all'), [page, setPage] = useState(0)
  const [source, setSource] = useState('')
  const [saved, setSaved] = useState<{ total: number; rows: SavedLead[]; sources?: string[] }>({ total: 0, rows: [] })
  const [target, setTarget] = useState<SavedLead>(), [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), lock = useRef(false)
  const [notice, setNotice] = useState(''), [error, setError] = useState(''), [refresh, reload] = useState(0)
  const sheet = book?.sheets[tab]
  const map = sheet && mapping(sheet.rows[header])
  const parsed = useMemo(() => sheet ? preview(sheet, header) : [], [sheet, header])
  const valid = useMemo(() => parsed.filter(x => !x.reason).map(x => x.lead), [parsed])
  const emails = valid.filter(l => l.business_email).length
  const query = search.trim().toLowerCase()
  const matches = useMemo(() => parsed.filter(({ lead, reason }) =>
    (filter === 'all' || (filter === 'issues' ? reason : !reason && (!!lead.business_email === (filter === 'email')))) &&
    (!query || columns.some(k => lead[k].toLowerCase().includes(query)))), [parsed, query, filter])
  const count = reading ? matches.length : saved.total
  const items: Item[] = reading ? matches.slice(page * 25, page * 25 + 25) :
    saved.rows.map(l => ({ lead: l, saved: l, reason: '' }))
  const canSave = api && !demo && book && !book.sample && valid.length > 0
  useEffect(() => {
    if (reading || !api) return
    let cancelled = false
    setLoading(true)
    setError('')
    const handle = setTimeout(async () => {
      try {
        const response = await api.listLeads(org, query, page, filter, source)
        if (cancelled) return
        if (!response.ok) { setSaved({ total: 0, rows: [] }); setError(response.message) }
        else if (page && !response.rows.length) setPage(0)
        else setSaved(response)
      } catch {
        if (!cancelled) { setSaved({ total: 0, rows: [] }); setError('Cannot load contacts. Please refresh.') }
      } finally { if (!cancelled) setLoading(false) }
    }, 180)
    return () => { cancelled = true; clearTimeout(handle) }
  }, [api, org, query, page, filter, refresh, reading, source])
  function reset() {
    setPage(0); setSearch(''); setSource(''); setFilter('all'); setChecked(false); setError(''); setNotice(''); setTarget(undefined)
  }
  function browse(value: boolean) {
    if (!value && !demo) { window.location.assign('/tickets'); return }
    reset(); setBook(undefined); setReading(value)
  }
  function read(next: Book, i = 0) { reset(); setBook(next); setTab(i); setHeader(headerIndex(next.sheets[i])) }
  function open(id: string) { if (demo) demo(id); else window.location.assign('/tickets/' + id) }
  async function store() {
    if (!api || !canSave || !checked || !book || !sheet || lock.current) return
    lock.current = true
    setBusy(true); setError('')
    let saved = 0, blocked = 0, confirmed = 0
    try {
      for (const chunk of batches(valid)) {
        const result = await api.saveLeads(org, { filename: book.file, sheet: sheet.name }, chunk)
        if (!result.ok) throw Error(result.message)
        saved += result.saved; blocked += result.blocked; confirmed += chunk.length
      }
      reset(); setBook(undefined); setReading(false)
      setNotice(`${saved} added or refreshed · ${blocked} opted out · ${confirmed - saved - blocked} unchanged · ${parsed.length - valid.length} skipped. No emails sent.`)
    } catch {
      setChecked(false)
      setError(`Save interrupted. ${saved} changes confirmed. Check Raw contacts before retrying. Repeated IDs will not create duplicates.`)
    } finally { lock.current = false; setBusy(false) }
  }
  async function start(form: FormData) {
    if (!target || !api || lock.current) return
    lock.current = true
    setBusy(true); setError('')
    const value = (name: string) => String(form.get(name) || '').trim()
    try {
      const result = await api.startLead(org, target.id, target.revision, value('subject'), value('service'), value('email'))
      if (result.ok) open(result.ticket)
      else setError(result.message)
    } catch { setError('Cannot confirm ticket creation. Refresh the list before trying again.') }
    finally { setBusy(false); lock.current = false }
  }
  return <div className="tk rc">
    {demo ? <button className="tk-text" onClick={() => demo()}><ArrowLeft size={15} />Outreach</button> :
      <a className="tk-text" href="/tickets"><ArrowLeft size={15} />Outreach</a>}
    <div className="tk-heading tk-row">
      <div><h1>Raw contacts</h1><small>Outreach · Separate from Clients until you move a contact</small></div>
      {reading ? (api || book) && <button disabled={busy} className="tk-secondary" onClick={() => browse(!api)}>
        <X size={15} />{api ? 'Back to list' : 'Clear preview'}</button> :
        <button className="tk-primary" onClick={() => browse(true)}><FileSpreadsheet size={16} />{demo ? 'Preview XLSX' : 'Import XLSX'}</button>}
    </div>
    {reading && <div className="rc-safe"><Lock size={15} />{!api || demo || book?.sample
      ? 'Preview only. The file stays in this tab. Nothing is imported or sent.'
      : 'Review locally first. Saving adds raw contacts only. No clients, tickets or emails are created.'}</div>}
    {reading && !book && <ImportFile onRead={read} />}
    {book && sheet && <section className="tk-panel rc-file">
      <div className="tk-row">
        <b>{book.file}</b>
        <div className="tk-flex">
          <select aria-label="Worksheet" disabled={busy} value={tab} onChange={e => read(book, Number(e.target.value))}>
            {book.sheets.map((s, i) => <option key={i} value={i}>{s.name}</option>)}
          </select>
          <select aria-label="Header row" disabled={busy} value={header} onChange={e => { reset(); setHeader(Number(e.target.value)) }}>
            {sheet.rows.slice(0, 25).map((r, i) => <option key={i} value={i}>Header · Row {r.number}</option>)}
          </select>
        </div>
      </div>
      {map?.error ? <p className="tk-alert" role="alert">{map.error}</p> : <>
        <small>17 columns matched by name · {sheet.hidden} hidden rows ignored · Deadlines in Sofia time</small>
        {!!map?.ignored.length && <small>Extra columns ignored · {map.ignored.join(', ')}</small>}
        <div className="rc-counts">
          {[['all','File rows',parsed.length],['email','With email',emails],['missing','No email',valid.length-emails],['issues','Skipped',parsed.length-valid.length]].map(([k,label,n]) =>
            <button key={k} aria-pressed={filter === k} onClick={() => { setPage(0); setFilter(String(k)) }}><b>{n}</b>{label}</button>)}
        </div>
        {canSave && <form className="tk-form" onSubmit={e => { e.preventDefault(); void store() }}>
          <label className="tk-check"><input type="checkbox" checked={checked} disabled={busy} onChange={e => setChecked(e.target.checked)} />
            Review complete. Save all {valid.length} valid rows, including those outside the current filter.</label>
          <small>Newer reports can refresh a matching ID before a ticket is opened. Known opt-outs and conflicting addresses are skipped. A listed address does not establish consent.</small>
          <button className="tk-primary" disabled={!checked || busy}>{busy ? 'Saving…' : 'Save to Raw contacts'}</button>
        </form>}
      </>}
    </section>}
    {notice && <p role="status" className="rc-safe">{notice}</p>}
    {error && <p role="alert" className="tk-alert">{error}</p>}
    {target && <form className="tk-panel tk-form rc-create" onSubmit={e => { e.preventDefault(); void start(new FormData(e.currentTarget)) }}>
      <div className="tk-row"><h2>{target.company_or_project}</h2><button type="button" className="tk-icon" aria-label="Cancel" disabled={busy} onClick={() => { setTarget(undefined); setError('') }}><X size={16} /></button></div>
      <p>{target.need}</p>
      <div className="tk-pair">
        <label>Recipient<input name="email" type="email" required readOnly={!!target.business_email} defaultValue={target.business_email} placeholder="Enter one verified address" /></label>
        <label>Service<input name="service" maxLength={90} required placeholder="e.g. Hosting" /></label>
      </div>
      <label>Subject<input name="subject" required maxLength={180} defaultValue={target.company_or_project.slice(0,180)} /></label>
      <div className="tk-row"><small>Opens a raw ticket only. No client or email will be created.</small>
        <button className="tk-primary" disabled={busy}>Create ticket</button></div>
    </form>}
    {!target && (!reading || (book && !map?.error)) && <section className="tk-panel">
      <div className="tk-tools">
        <label className="tk-search"><Search size={16} /><input placeholder="Search project, email, need or status" aria-label="Search raw contacts"
          value={search} maxLength={254} onChange={e => { setPage(0); setSearch(e.target.value) }} /></label>
        {!reading && <>
          <SourceFilter sources={saved.sources} value={source} onChange={value => { setPage(0); setSource(value) }} />
          <select aria-label="Filter contacts" value={filter} onChange={e => { setPage(0); setFilter(e.target.value) }}>
            {Object.entries(filters).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
          </select>
          <button className="tk-icon" aria-label="Refresh" onClick={() => reload(refresh + 1)}><RefreshCw size={16} /></button>
        </>}
      </div>
      <div className="rc-grid rc-th"><span>Company or project</span><span>Source · Grade</span><span>Status · Deadline</span><span>Contact</span></div>
      {loading ? <p className="tk-empty">Loading…</p> : items.length ? items.map((item, i) =>
        <Row key={item.saved?.id || [tab, header, item.lead.row, i].join('-')} item={item}
          start={r => { if (r.ticket_id) open(r.ticket_id); else { setTarget(r); setError('') } }} />)
        : <div className="tk-empty"><Inbox size={29} /><h2>No matching contacts</h2></div>}
      <footer className="tk-row">
        <small>{count} results · Select a row for details</small>
        <div className="tk-flex">
          <button className="tk-icon" disabled={page === 0 || loading} aria-label="Previous page" onClick={() => setPage(page-1)}><ChevronLeft size={15} /></button>
          <small>{page + 1} / {Math.max(1, Math.ceil(count / 25))}</small>
          <button className="tk-icon" disabled={(page+1)*25 >= count || loading} aria-label="Next page" onClick={() => setPage(page+1)}><ChevronRight size={15} /></button>
        </div>
      </footer>
    </section>}
  </div>
}
