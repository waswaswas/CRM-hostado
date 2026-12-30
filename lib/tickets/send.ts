import type { RequestData, Result } from './model'
import { normalize } from './model'
import { renderMail } from './signature'
import type { EmailConfig } from '@/lib/email-provider'

export type Delivery = {
  config: EmailConfig | null
  reserve: (cmd: Record<string, string>) => Promise<string>
  send: (args: { to: string; subject: string; html: string; text: string }, config: EmailConfig) => Promise<{ success: boolean; messageId?: string }>
  finish: (id: string, ok: boolean, provider: string | null) => Promise<void>
}
export async function deliver(cmd: Extract<RequestData['command'], { kind: 'send' }>, io: Delivery): Promise<Result> {
  const config = io.config
  if (!config) return { ok: false, message: 'Configure the organization mailbox before sending.' }
  const subject = cmd.subject.trim(), to = normalize(cmd.address)
  const { text, html, invalid } = renderMail(cmd.body, cmd.signatureHtml)
  if (invalid || text.length > 20000) return { ok: false, message: 'Check the signature and message length.' }
  const id = await io.reserve({ kind: 'send', subject, body: text, address: to, key: cmd.key, html, sender: config.from.email, senderName: config.from.name })
  try {
    const result = await io.send({ to, subject, html, text }, config)
    await io.finish(id, result.success, result.messageId || null)
    return result.success ? { ok: true, id } : { ok: false, message: 'SMTP reported a failure. Check the mailbox before trying again.' }
  } catch {
    return { ok: false, message: 'Delivery is unconfirmed. Check the mailbox and ask an administrator to reconcile this send. Do not resend.' }
  }
}
