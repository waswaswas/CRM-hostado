import { parseDocument } from 'htmlparser2'
import { emailHtml } from './model'

// Rebuild an email-safe fragment. Never insert an imported HTML document directly.
const tags = new Set('table thead tbody tfoot tr td th a img p span div strong b em i u br hr small font ul ol li h1 h2 h3'.split(' '))
const styles = /^(?:font(?:-family|-size|-style|-weight)?|color|background(?:-color)?|line-height|text-(?:decoration|align)|vertical-align|width|max-width|height|margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left))?|border(?:-(?:top|right|bottom|left|collapse|spacing|radius|color))?)$/
const escape = (v: string) => v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
function inlineStyle(value: string) {
  return value.split(';').map(rule => {
    const [key, val, ...rest] = rule.split(':').map(s => s.trim())
    if (rest.length || !styles.test(key) || !val || !/^[\w\s#.,%'"!-]+$/.test(val)) return ''
    return key + ':' + val
  }).filter(Boolean).join(';')
}
function safeLink(value: string, image: boolean) {
  if (/[\u0000-\u0020\u007f\\]/.test(value)) return false
  try {
    const url = new URL(value)
    return !url.username && !url.password && (image ? url.protocol === 'https:' :
      ['https:','http:','mailto:','tel:'].includes(url.protocol))
  } catch { return false }
}
export function cleanSignature(source: string) {
  return cleanFragment(source, 24000)
}

// The saved email includes the escaped message as well as the signature.
// Only use the allowlisted fragment for display, never the original database HTML.
export function cleanSentEmail(source: string) {
  return cleanFragment(source, 256000).html
}

function cleanFragment(source: string, limit: number) {
  if (!source || source.length > limit) return { html: '', text: '' }
  const doc = parseDocument(source)
  let text = ''
  function walk(nodes: typeof doc.children, depth: number): string {
    if (depth > 32) return ''
    return nodes.map(node => {
      if (node.type === 'text') {
        text += node.data.replace(/\s+/g,' ')
        return escape(node.data)
      }
      if (node.type !== 'tag') return ''
      const tag = node.name
      if (tag === 'body' || tag === 'html') return walk(node.children, depth+1)
      if (!tags.has(tag)) return ''
      const attrs: string[] = []
      const put = (k: string, v: string) => attrs.push(k + '="' + escape(v) + '"')
      const a = node.attribs
      if (a.style) {
        const css = inlineStyle(a.style)
        if (css) put('style', css)
      }
      for (const key of ['width','height','cellpadding','cellspacing','border','colspan','rowspan'])
        if (/^\d{1,4}%?$/.test(a[key] || '')) put(key,a[key])
      if (/^(left|right|center)$/.test(a.align)) put('align',a.align)
      if (/^(top|middle|bottom)$/.test(a.valign)) put('valign',a.valign)
      if (tag === 'img') {
        if (!safeLink(a.src, true)) return ''
        put('src',a.src)
        put('alt',a.alt || '')
        if (a.alt) text += a.alt
      }
      if (tag === 'a' && safeLink(a.href, false)) {
        put('href',a.href)
        put('target','_blank')
        put('rel','noopener noreferrer')
      }
      const start = '<' + tag + (attrs.length ? ' ' + attrs.join(' ') : '') + '>'
      if (tag === 'br' || tag === 'hr') text += '\n'
      if (tag === 'br' || tag === 'img' || tag === 'hr') return start
      const children = walk(node.children, depth+1)
      if (/^(p|div|li|td|tr|th|h[123])$/.test(tag)) text += '\n'
      return start + children + '</' + tag + '>'
    }).join('')
  }
  const html = walk(doc.children,0).trim()
  text = text.replace(/[ \t]+/g,' ').replace(/ *\n[ \n]*/g,'\n').trim()
  return { html: text || html.includes('<img ') ? html : '', text }
}
export function renderMail(message: string, signatureHtml?: string) {
  const body = message.trim()
  const signature = cleanSignature(signatureHtml || '')
  return {
    html: emailHtml(body) + (signature.html ? '<div style="margin-top:16px">' + signature.html + '</div>' : ''),
    text: [body,signature.text].filter(Boolean).join('\n\n'),
    invalid: !!signatureHtml && !signature.html
  }
}
