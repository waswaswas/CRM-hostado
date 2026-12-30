import 'server-only'
import Imap from 'imap'
import { simpleParser } from 'mailparser'
import { normalize, validAddress } from './model'
import { matchReply, messageText, saveReply, sentThreads, settledReplies, type Match, type ReplySession } from './replies'

type Item = { attrs: Imap.ImapMessageAttributes; source: Buffer }
const fields = 'HEADER.FIELDS (MESSAGE-ID IN-REPLY-TO REFERENCES FROM TO CC AUTO-SUBMITTED X-AUTOREPLY X-AUTORESPOND PRECEDENCE LIST-ID)'
const maxBytes = 5 * 1024 * 1024

function fetchMail(imap: Imap, uids: number[], headers: boolean): Promise<Item[]> {
  return new Promise((resolve,reject) => {
    const fetch = imap.fetch(uids, { bodies:headers ? fields : '', size:true, markSeen:false })
    const items: Item[] = []
    fetch.on('message', msg => {
      let attrs: Imap.ImapMessageAttributes | undefined
      let length = 0
      const chunks: Buffer[] = []
      msg.on('attributes', value => { attrs = value })
      msg.on('body', stream => {
        stream.on('error',reject)
        stream.on('data',(chunk:Buffer) => {
          length += chunk.length
          if (length <= (headers ? 65536 : maxBytes)) chunks.push(chunk)
        })
      })
      msg.once('end',() => {
        if (attrs && length > 0 && length <= (headers ? 65536 : maxBytes))
          items.push({ attrs, source:Buffer.concat(chunks) })
      })
      msg.once('error',reject)
    })
    fetch.once('error',reject)
    fetch.once('end',() => resolve(items))
  })
}

function mailboxConfig() {
  const host = process.env.IMAP_HOST?.trim(), port = Number(process.env.IMAP_PORT)
  const user = process.env.IMAP_USER?.trim(), password = process.env.IMAP_PASSWORD
  const mailbox = normalize(process.env.SMTP_FROM_EMAIL)
  if (!host || !user || !password || !validAddress(mailbox) || !Number.isInteger(port) ||
      port < 1 || port > 65535 || process.env.IMAP_TLS === 'false') return null
  return { host,port,user,password,mailbox }
}

// A read-only session, independent of the CRM Emails importer. No \Seen flags, client creation or auto-replies.
export async function collectReplies(s: ReplySession, ticketId?: string) {
  const config = mailboxConfig()
  if (!config) throw new Error('inbox_config')
  const { mailbox,host,port,user,password } = config
  const threads = await sentThreads(s,mailbox)
  const targets = Array.from(threads.values()).filter(parent => parent && (!ticketId || parent.ticket === ticketId))
  if (!targets.length) return 0
  const since = new Date(Math.max(Date.now()-30*86400000,targets.reduce((min,t) =>
    t ? Math.min(min,t.sent) : min,Date.now()))-86400000)
  const search: unknown[] = ['UNDELETED',['SINCE',since],
    ['OR',['HEADER','In-Reply-To','@'],['HEADER','References','@']]]
  if (ticketId && targets.every(t => t?.to === targets[0]?.to)) search.push(['FROM',targets[0]!.to])

  const imap = new Imap({ host,port,user,password,tls:true,tlsOptions:{servername:host,rejectUnauthorized:true},
    authTimeout:8000,connTimeout:8000,keepalive:false })
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const failure = new Promise<never>((_,reject) => {
    timer = setTimeout(() => reject(new Error('inbox_timeout')),25000)
    imap.on('error',reject)
    imap.once('close',() => { if (!stopped) reject(new Error('inbox_closed')) })
  })
  async function scan() {
    const uids = await new Promise<number[]>((resolve,reject) => {
      imap.once('ready',() => imap.openBox('INBOX',true,err => {
        if (err) return reject(err)
        imap.search(search,(error,ids) => error ? reject(error) : resolve(ids))
      }))
      imap.connect()
    })
    let count = 0
    const recent = uids.sort((a,b) => b-a).slice(0,200)
    for (let i=0; i<recent.length && !stopped; i+=40) {
      const headers = await fetchMail(imap,recent.slice(i,i+40),true)
      const candidates: { attrs: Imap.ImapMessageAttributes; match: Match }[] = []
      for (const { attrs,source } of headers) {
        if (stopped) return count
        const mail = await simpleParser(source)
        const match = matchReply(s.org,mailbox,threads,mail,attrs.date)
        if (!match || (ticketId && match.ticket !== ticketId)) continue
        candidates.push({ attrs,match })
      }
      const known = await settledReplies(s,candidates.map(c => c.match.id))
      for (const { attrs,match } of candidates) {
        if (stopped) return count
        if (known.has(match.id)) continue
        const added = await saveReply(s,match,async () => {
          if (stopped) return ''
          if ((attrs.size || 0) > maxBytes) return '[Large reply. Open the original email in the mailbox.]'
          const [full] = await fetchMail(imap,[attrs.uid],false)
          if (!full || full.attrs.uid !== attrs.uid) return ''
          const parsed = await simpleParser(full.source,{skipImageLinks:true,skipTextToHtml:true,maxHtmlLengthToParse:maxBytes})
          const verified = matchReply(s.org,mailbox,threads,parsed,full.attrs.date)
          return !stopped && verified?.id === match.id && verified.ticket === match.ticket ? messageText(parsed) : ''
        })
        if (added) count++
      }
    }
    return count
  }
  try {
    return await Promise.race([scan(),failure])
  } finally {
    stopped = true
    clearTimeout(timer)
    imap.destroy()
  }
}
