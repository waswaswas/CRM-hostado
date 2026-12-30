'use server'

import { getHostadoOrganizationId } from '@/app/actions/organizations'
import { uuid } from '@/lib/tickets/model'
import { dotbotMode, ticketSession } from '@/lib/tickets/server'
import { collectReplies } from '@/lib/tickets/reply-inbox'

const running = new Map<string,Promise<number>>()

export async function checkOutreachReplies(org: string, ticketId?: string) {
  try {
    if (dotbotMode() !== 'enabled' || !uuid(org) || (ticketId !== undefined && !uuid(ticketId)))
      return { ok:false as const }
    const session = await ticketSession(org)
    if (session.org !== org || !await session.allowed('email') || await getHostadoOrganizationId() !== org)
      return { ok:false as const }
    // Never use a caller-supplied mailbox, message, sender or organization for the IMAP login.
    const key = org + '/' + (ticketId || '*') + '/' + session.me
    let work = running.get(key)
    if (!work) {
      work = collectReplies(session,ticketId).finally(() => running.delete(key))
      running.set(key,work)
    }
    return { ok:true as const, count:await work }
  } catch (error) {
    // Don't expose email content, credentials, server responses or connection strings.
    const code = (error as {code?: unknown})?.code
    console.warn('[Outreach] Reply check failed', typeof code === 'string' && /^[A-Z0-9_]{2,45}$/.test(code) ? code : 'SYNC_ERROR')
    return { ok:false as const }
  }
}
