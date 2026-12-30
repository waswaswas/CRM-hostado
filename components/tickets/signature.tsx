'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Eye, Moon, Sun } from 'lucide-react'
import { useTheme } from '@/components/theme-provider'
import { emailHtml } from '@/lib/tickets/model'
import { cleanSentEmail, renderMail } from '@/lib/tickets/signature'
import { personalize, type Draft, type Signature, type SignatureChoice } from '@/lib/tickets/templates'

export function selectedSignature(choice: SignatureChoice, signatures: Signature[]) {
  if (choice.signature_html != null) return choice.signature_html
  const saved = signatures.find(s => choice.signature_id ? s.id === choice.signature_id : s.is_default)
  return saved?.html_content?.trim() || (saved?.text_content?.trim() ? emailHtml(saved.text_content) : '')
}

export function SignatureField({ choice, signatures, change }: {
  choice: SignatureChoice; signatures: Signature[]; change: (choice: SignatureChoice) => void
}) {
  const selected = choice.signature_html != null ? 'html' : choice.signature_id || ''
  const missing = choice.signature_id && !signatures.some(s => s.id === choice.signature_id)
  const defaultName = signatures.find(s => s.is_default)?.name
  return <div className="tk-signature-choice">
    <select aria-label="Sender signature" value={selected} onChange={e => {
      const value = e.target.value
      change(value === 'html' ? { signature_id: null, signature_html: selectedSignature(choice,signatures) } :
        { signature_id: value || null, signature_html: null })
    }}>
      <option value="">Profile default{defaultName ? ' · ' + defaultName : ''}</option>
      {missing && <option value={choice.signature_id!} disabled>Signature unavailable</option>}
      {signatures.map(s => <option key={s.id} value={s.id}>{s.name}{s.html_content?.trim() ? ' · HTML' : ''}</option>)}
      <option value="html">Custom HTML…</option>
    </select>
    {selected === 'html' && <>
      <textarea className="tk-html" aria-label="HTML signature" maxLength={24000} rows={5} spellCheck={false}
        placeholder="<strong>Your name</strong><br>Company" value={choice.signature_html || ''}
        onChange={e => change({ signature_id: null, signature_html: e.target.value })} />
      <small>Paste your HTML signature. Unsupported tags and styles are removed for email.</small>
    </>}
    {selected !== 'html' && !selectedSignature(choice, signatures) && <small role="status">No saved signature available. Choose Custom HTML to add one.</small>}
  </div>
}

// Local display styles only. The sent HTML and the stored message remain unchanged.
function MailFrame({ html, history = false }: { html: string; history?: boolean }) {
  const { theme } = useTheme()
  const [override, setOverride] = useState<boolean>()
  const dark = override ?? theme !== 'light'
  const [images, allow] = useState(false)
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState<number>()
  const remote = Array.from(html.matchAll(/<img [^>]*src="([^"]+)"/g)).some(m => !m[1].startsWith('https://hostado.net/'))
  const policy = "default-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src " + (images ? 'https:' : 'https://hostado.net')
  const css = `
    html,body{background:transparent;margin:0;padding:0}
    body{font:14px/1.6 Arial,sans-serif;overflow-wrap:anywhere;display:flow-root;color:${dark ? '#e2e8f0' : '#1e293b'}}
    body>div:first-child{font:inherit!important}
    a{color:${dark ? '#7dc3ff' : '#1268ba'};pointer-events:none}
    img,table{max-width:100%!important}
    img{object-fit:contain}
    ${dark ? `
      body *{background:transparent!important;color:inherit!important}
      a,a *,[style*="color:#1297f0" i]{color:#71bdfb!important}
    ` : ''}
    @media(max-width:440px){
      table,tbody,tr,td,th{display:block;width:auto!important;max-width:100%!important}
      td,th{padding-left:0!important;padding-right:0!important}
      td:empty{display:none}
    }`
  const src = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy +
    '"><meta name="referrer" content="no-referrer"><style>' + css + '</style></head><body>' + html + '</body></html>'

  // Same-origin permits measuring the script-free frame after images or the dialog resize.
  useEffect(() => {
    const el = frame.current
    if (!el) return
    let observer: ResizeObserver | undefined
    function measure() {
      observer?.disconnect()
      const body = el?.contentDocument?.body
      if (!body || !body.childNodes.length) return
      const update = () => setHeight(Math.ceil(body.getBoundingClientRect().height) + 2)
      update()
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(update)
        observer.observe(body)
      }
    }
    el.addEventListener('load',measure)
    measure()
    return () => { observer?.disconnect(); el.removeEventListener('load',measure) }
  }, [src])

  return <div className={history ? 'tk-mail-inline' : 'tk-email-preview'}>
    {!history && <div className="tk-row tk-preview-bar">
      <small>Message preview</small>
      <button className="tk-preview-switch" type="button" onClick={() => setOverride(!dark)}>
        {dark ? <Sun size={14} /> : <Moon size={14} />}{dark ? 'Light preview' : 'Dark preview'}
      </button>
    </div>}
    <div className={'tk-mail-canvas' + (history ? '' : dark ? ' is-dark' : ' is-light')}>
      <iframe ref={frame} style={{ height }} title={history ? 'Sent email' : 'Email preview'} sandbox="allow-same-origin"
        referrerPolicy="no-referrer" srcDoc={src} />
    </div>
    {remote && !images && <button className="tk-text" type="button" onClick={() => allow(true)}>Load external images</button>}
  </div>
}

export function SentMessage({ source, text }: { source: string; text: string }) {
  const html = useMemo(() => cleanSentEmail(source), [source])
  const [plain, setPlain] = useState(false)
  if (!html) return <p>{text}</p>
  return <>
    {plain ? <p>{text}</p> : <MailFrame html={html} history />}
    <button className="tk-mail-format" type="button" onClick={() => setPlain(!plain)}>{plain ? 'Show HTML' : 'Show plain text'}</button>
  </>
}

export function EmailPreview({ body, signatureHtml }: { body: string; signatureHtml?: string }) {
  const { html, invalid } = renderMail(body,signatureHtml)
  return <>
    {invalid && <p className="tk-alert">Check your signature HTML.</p>}
    <MailFrame html={html} />
  </>
}

export function TemplatePreview({ draft, signatures }: { draft: Draft; signatures: Signature[] }) {
  const [contact, setContact] = useState(draft.language === 'BG' ? 'Мария Демо' : 'Alex Morgan')
  const mail = personalize(draft,{ service: draft.language === 'BG' ? 'Хостинг' : 'Hosting',
    client: { id: '', name: contact, company: 'Studio Aurora', email: null, phone: null } })
  return <div className="tk-form">
    <label>Example recipient<input value={contact} maxLength={160} onChange={e => setContact(e.target.value)} /></label>
    <div className="tk-mail-subject"><small>Subject</small><b>{mail.subject}</b></div>
    <EmailPreview body={mail.body} signatureHtml={selectedSignature(draft, signatures)} />
  </div>
}

export function PreviewButton({ onClick }: { onClick: () => void }) {
  return <button className="tk-secondary" type="button" onClick={onClick}><Eye size={15} />Preview</button>
}
