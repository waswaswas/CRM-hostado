import type { Language, Ticket } from './model'

export const templateLimit = 5
export type SignatureChoice = { signature_id?: string | null; signature_html?: string | null }
export type Draft = SignatureChoice & { name: string; language: Language; subject: string; body: string }
export type Template = Draft & { id: string; revision: number; slot: number }
export type Signature = { id: string; name: string; text_content: string | null; html_content: string | null; is_default: boolean }
export type Library = { templates: Template[]; signatures: Signature[]; signatureError: boolean }
export type TemplateChange =
  | { kind: 'add'; draft: Draft }
  | { kind: 'edit'; id: string; revision: number; draft: Draft }
  | { kind: 'delete'; id: string; revision: number }

export const tokens = ['greeting','name','company','service'] as const
export function checkDraft(d: Draft) {
  const validLine = (s: string, n: number) => typeof s === 'string' && !!s.trim() &&
    s.length <= n && !/[\u0000-\u001f\u007f]/.test(s)
  if (!d || !validLine(d.name,80) || !validLine(d.subject,180) || !['BG','INT'].includes(d.language) ||
      typeof d.body !== 'string' || !d.body.trim() || d.body.length > 20000 || d.body.includes('\0'))
    return 'Enter a name, language, subject and message within the limits.'
  if (d.signature_html != null && (d.signature_id != null || typeof d.signature_html !== 'string' ||
      d.signature_html.length > 24000 || !d.signature_html.trim() || d.signature_html.includes('\0')))
    return 'Enter a valid HTML signature, up to 24,000 characters.'
  const clean = (d.subject + '\n' + d.body).replace(/\{\{(greeting|name|company|service)\}\}/g,'')
  if (clean.includes('{{') || clean.includes('}}')) return 'Use the available personalization fields.'
}

export function personalize(d: Draft, t: Pick<Ticket, 'client' | 'recipientName' | 'service'>) {
  const singleLine = (s?: string | null) => s?.replace(/\s+/g,' ').trim() || ''
  const name = singleLine(t.recipientName ?? t.client.name)
  const person = name.includes('@') ? '' : name
  const greeting = d.language === 'BG' ? 'Здравейте' + (person ? ', ' + person : '') + ',' :
    'Hello' + (person ? ' ' + person : '') + ','
  const fields = { greeting, name: person, company: singleLine(t.client.company), service: singleLine(t.service) }
  const fill = (s: string) => s.replace(/\{\{(greeting|name|company|service)\}\}/g, (_, key: keyof typeof fields) => fields[key])
  return { subject: fill(d.subject), body: fill(d.body) }
}
