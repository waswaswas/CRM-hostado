import { normalize, validAddress, type Language } from '../model'
import type { Sheet, SheetRow } from './workbook'

// The export contract is keyed by header, never by column position.
export const columns = [
  'lead_id', 'company_or_project', 'market', 'score', 'grade', 'need',
  'business_email', 'business_phone', 'official_website', 'source_platform',
  'source_url', 'budget', 'deadline_date', 'deadline_time_sofia', 'status',
  'reported_date_sofia', 'notes'
] as const
export type Column = typeof columns[number]
export type Lead = Record<Column, string> & { row: number }
export type SavedLead = Lead & {
  bookmarked: boolean
  assigned_to: string | null; ticket_version: number | null; ticket_closed: boolean
  outreach_language?: Language | null
  id: string; filename: string; sheet: string; revision: number; ticket_id: string | null
  known: boolean; removed: boolean; blocked: boolean; client_id: string | null; contact_name: string; source: string
}
export type Source = { filename: string; sheet: string }
export type PreviewRow = { lead: Lead; reason: string }
export const batchSize = 250
export const byteLimit = 650000
export const sample: Sheet = {
  name: 'Leads', hidden: 0,
  rows: [
    [...columns],
    ['demo-01','Studio Aurora','BG','92.5','A','Managed hosting for an online shop','office@aurora.example','+359 000 000 001','https://aurora.example','Demo','https://demo.example/1','EUR 950','2031-02-01','14:30','PROSPECT','2031-01-03','Review migration needs.'],
    ['demo-02','Atelier Nova','INTL','77.5','B','Website redesign','','','','Demo','https://demo.example/2','EUR 2100','','','RECHECK','2031-01-03','Contact details missing.'],
    ['demo-03','Horizon','BG','','','Move a database','ops@horizon.example','','','Demo','https://demo.example/3','','2025-01-01','','DEADLINE_PASSED','2031-01-03','Closed call.'],
    ['demo-02','Atelier Nova','INTL','77.5','B','Website redesign','','','','Demo','https://demo.example/2','EUR 2100','','','RECHECK','2031-01-03','Contact details missing.']
  ].map((values, i) => ({ number: i + 1, values, formulas: [] }))
}

function headers(row: SheetRow) {
  return Array.from(row.values, value => normalize(value).replace(/\s+/g, '_'))
}
export function headerIndex(sheet: Sheet) {
  return Math.max(0, sheet.rows.slice(0, 25).findIndex(r => headers(r).includes('lead_id')))
}
export function mapping(row: SheetRow) {
  const keys = headers(row)
  const missing = columns.filter(k => !keys.includes(k))
  const repeated = columns.filter(k => keys.indexOf(k) !== keys.lastIndexOf(k))
  const ignored = keys.filter(k => k && !columns.includes(k as Column))
  const error = missing.length ? 'Missing columns: ' + missing.join(', ') :
    repeated.length ? 'Repeated columns: ' + repeated.join(', ') : ''
  return { indexes: columns.map(k => keys.indexOf(k)), ignored, error }
}
export function line(value: unknown, length: number, required = false): value is string {
  return typeof value === 'string' && value === value.trim() && (!required || !!value) &&
    value.length <= length && !/[\u0000-\u001f\u007f]/.test(value)
}
function isoDate(s: string) {
  return /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
}
const limits: Record<Column, number> = {
  lead_id: 500, company_or_project: 500, market: 40, score: 16, grade: 16, need: 4000,
  business_email: 254, business_phone: 80, official_website: 2048, source_platform: 160,
  source_url: 2048, budget: 240, deadline_date: 10, deadline_time_sofia: 5, status: 100,
  reported_date_sofia: 10, notes: 8000
}
export function problem(l: Lead): string {
  if (!l || !Number.isSafeInteger(l.row) || l.row < 1 || l.row > 1048576 ||
      Object.keys(l).length !== columns.length + 1) return 'Invalid row'
  for (const k of columns) {
    const v = l[k]
    if (!Object.hasOwn(l, k) || typeof v !== 'string' || v.length > limits[k] || v.includes('\0') ||
        (k !== 'notes' && k !== 'need' && !line(v, limits[k]))) return 'Check ' + k
  }
  if (!l.lead_id || !l.company_or_project) return 'Missing ID or project'
  if (l.business_email && (!validAddress(l.business_email) || normalize(l.business_email) !== l.business_email))
    return 'Expected one email'
  if (!isoDate(l.reported_date_sofia) || (l.deadline_date && !isoDate(l.deadline_date))) return 'Check date'
  if (l.deadline_time_sofia && !/^([01]\d|2[0-3]):[0-5]\d$/.test(l.deadline_time_sofia)) return 'Check Sofia time'
  if (l.score && !/^\d+(\.\d+)?$/.test(l.score)) return 'Check score'
  return ''
}

export function preview(sheet: Sheet, index: number): PreviewRow[] {
  const { indexes, error } = mapping(sheet.rows[index])
  if (error) return []
  const latest = new Map<string, PreviewRow>()
  return sheet.rows.slice(index + 1).map(r => {
    const lead = { row: r.number } as Lead
    columns.forEach((k, i) => { lead[k] = r.values[indexes[i]] || '' })
    lead.business_email = normalize(lead.business_email)
    const result = { lead, reason: r.formulas.some(i => indexes.includes(i)) ? 'Formula or cell error' : problem(lead) }
    if (!result.reason) {
      const prior = latest.get(lead.lead_id)
      if (prior && prior.lead.reported_date_sofia >= lead.reported_date_sofia) result.reason = 'Duplicate ID'
      else {
        if (prior) prior.reason = 'Duplicate ID'
        latest.set(lead.lead_id, result)
      }
    }
    return result
  })
}

export function validBatch(source: Source, leads: Lead[]) {
  return !!source && line(source.filename, 255, true) && /\.xlsx$/i.test(source.filename) &&
    line(source.sheet, 100, true) && Array.isArray(leads) && leads.length > 0 && leads.length <= batchSize &&
    leads.every(l => !problem(l)) && new Set(leads.map(l => l.lead_id)).size === leads.length &&
    new TextEncoder().encode(JSON.stringify(leads)).length <= byteLimit
}
export function batches(rows: Lead[]) {
  const chunks: Lead[][] = []
  let current: Lead[] = [], size = 2
  for (const row of rows) {
    const bytes = new TextEncoder().encode(JSON.stringify(row)).length + 1
    if (current.length === batchSize || size + bytes > byteLimit) {
      chunks.push(current)
      size = 2
      current = []
    }
    current.push(row)
    size += bytes
  }
  if (current.length) chunks.push(current)
  return chunks
}
