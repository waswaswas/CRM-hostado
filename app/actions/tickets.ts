'use server'

import { revalidatePath } from 'next/cache'
import { getOrganizationEmailConfigForSendingById } from '@/lib/organization-mail'
import { sendEmail } from '@/lib/email-provider'
import { validate, type RequestData, type Result } from '@/lib/tickets/model'
import { ticketSession, checked, TicketError, clientRows, dotbotMode } from '@/lib/tickets/server'
import { deliver } from '@/lib/tickets/send'

export async function ticketsForClient(clientId: string) {
  return clientRows(clientId)
}
const errors: Record<string, string> = {
  ticket_changed: 'This ticket changed. Refresh before continuing.',
  ticket_forbidden: 'You do not have permission for this action.',
  ticket_client: 'Contact is unavailable. Choose a current GMS contact.',
  ticket_duplicate_client: 'This email is already in Raw contacts or Clients. Search for that address.',
  ticket_similar: 'An open ticket already exists for this service. Review it before creating another.',
  ticket_ambiguous: 'Review duplicate or archived GMS contacts before proceeding.',
  lead_active: 'An active ticket already exists. Search Outreach for the address.',
  lead_blocked: 'This address has opted out.',
  ticket_pending: 'An email is awaiting confirmation. Do not resend.',
  ticket_recipient: 'The contact email changed. Refresh before continuing.',
  ticket_blocked: 'This address has opted out.',
  ticket_sequence: 'An offer sequence is already active. Pause it in Offers before emailing manually.',
  ticket_assignee: 'Select an active teammate with Outreach access.',
  ticket_link: 'This email is already linked or unavailable.',
  ticket_closed: 'Reopen the ticket before making changes.',
  ticket_offer: 'Choose an offer belonging to this contact.',
  ticket_date: 'Select a future date.',
}
export async function updateTicket(input: RequestData): Promise<Result> {
  try {
    const invalid = validate(input)
    if (invalid) return { ok: false, message: invalid }
    const { db, org, me, allowed } = await ticketSession(input.org)
    const cmd = input.command
    const mode = dotbotMode()
    if (cmd.kind === 'promote' && mode !== 'enabled') throw new TicketError('Raw contacts are disabled.')
    // New conversations must go through startLead with an organization-scoped raw ID.
    if (cmd.kind === 'create') throw new TicketError('Choose a saved raw contact to start outreach.')
    const change = async (value: object): Promise<string> => checked(await db.rpc(mode === 'enabled' ? 'gms_outreach_change' : 'gms_ticket_change', {
      p_org: org, p_actor: me, p_ticket: input.ticket || null, p_version: input.revision ?? null, p_cmd: { ...value, outreach: mode === 'enabled' }
    }))
    let result: Result
    if (cmd.kind === 'send') {
      if (!await allowed('email')) throw new TicketError('Emails permission is required.')
      const { config } = await getOrganizationEmailConfigForSendingById(org)
      result = await deliver(cmd, {
        config,
        reserve: change,
        send: sendEmail,
        finish: async (id, ok, provider) => {
          checked(await db.rpc(mode === 'enabled' ? 'gms_outreach_finish' : 'gms_ticket_finish', { p_org: org, p_ticket: id, p_mail: cmd.key, p_ok: ok, p_provider: provider }))
        }
      })
      revalidatePath('/emails')
    } else result = { ok: true, id: await change(cmd) }
    revalidatePath('/tickets', 'layout')
    revalidatePath('/clients', 'layout')
    revalidatePath('/dashboard')
    return result
  } catch (e) {
    const message = e instanceof TicketError ? e.message : errors[e instanceof Error ? e.message : '']
    return { ok: false, message: message || 'Could not save this change. Refresh and check the ticket history.' }
  }
}
