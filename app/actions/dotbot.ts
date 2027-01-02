'use server'

import { revalidatePath } from 'next/cache'
import { line, validBatch, type Lead, type SavedLead, type Source } from '@/lib/tickets/dotbot/leads'
import { checked, ticketSession, TicketError, dotbotMode } from '@/lib/tickets/server'
import { uuid, validAddress, normalize, type Language } from '@/lib/tickets/model'

async function access(org: string) {
  if (dotbotMode() !== 'enabled' || !uuid(org)) throw new TicketError('This preview cannot access saved leads.')
  return ticketSession(org)
}
function failure(e: unknown) {
  const messages: Record<string, string> = {
    lead_in_clients: 'This address is already in Clients. You can only start outreach with a raw contact.',
    lead_duplicate: 'This address is already in Raw contacts.',
    lead_locked: 'You cannot change an email after a ticket or opt-out.',
    ticket_assignee: 'Choose a teammate with Outreach access.',
    ticket_closed: 'Reopen this ticket before changing the assignee.',
    ticket_changed: 'This ticket has changed. Check the refreshed list.',
    ticket_pending: 'Please wait for email delivery confirmation.',
    ticket_recipient: 'Check the contact email and try again.',
    ticket_forbidden: 'You also need Clients access to convert a contact.',
    ticket_ambiguous: 'Review duplicate or archived client records first.',
    lead_conflict: 'Review duplicate active clients before proceeding.',
    lead_active: 'This address has an open ticket. Search Outreach by email.',
    lead_missing: 'Lead unavailable. Refresh the list.',
    lead_blocked: 'This recipient has opted out.',
    lead_forbidden: 'Outreach access required.',
  }
  const message = e instanceof TicketError ? e.message : e instanceof Error ? messages[e.message] : ''
  return { ok: false as const, message: message || 'Could not confirm the result. Refresh before continuing.' }
}
export async function listLeads(org: string, search: string, page: number, filter: string, source = '') {
  try {
    if (!['all','email','missing','open','clients','new','eligible','deleted','bookmarked'].includes(filter) || !line(search, 254) || !line(source, 160) || !Number.isInteger(page) || page < 0 || page > 1000000) throw new TicketError('Check the filter.')
    const { db, me } = await access(org)
    const result: { total: number; rows: SavedLead[]; sources: string[] } = checked(await db.rpc('gms_raw_contacts_page', {
      p_org: org, p_actor: me, p_query: search, p_page: page, p_filter: filter, p_source: source
    }))
    return { ok: true as const, ...result }
  } catch (e) { return failure(e) }
}
export async function saveLeads(org: string, source: Source, leads: Lead[]) {
  try {
    if (!validBatch(source, leads)) throw new TicketError('Invalid batch. Review the file before saving.')
    const { db, me } = await access(org)
    const result: { saved: number; blocked: number } = checked(await db.rpc('gms_lead_import', {
      p_org: org, p_actor: me, p_filename: source.filename, p_sheet: source.sheet, p_rows: leads
    }))
    return { ok: true as const, ...result }
  } catch (e) { return failure(e) }
}
export async function startLead(org: string, id: string, revision: number, subject: string, service: string, email: string) {
  try {
    if (!validAddress(email) || !Number.isSafeInteger(revision)) throw new TicketError('Check the email and refresh the contact.')
    if (!uuid(id) || !line(subject, 180, true) || !line(service, 90, true)) throw new TicketError('Enter a subject and service.')
    const { db, me } = await access(org)
    const ticket: string = checked(await db.rpc('gms_lead_start', {
      p_org: org, p_actor: me, p_lead: id, p_revision: revision, p_email: normalize(email), p_subject: subject, p_service: service
    }))
    revalidatePath('/tickets', 'layout')
    return { ok: true as const, ticket }
  } catch (e) { return failure(e) }
}

type ContactFields = { name: string; company: string; email: string; phone: string; website: string; need: string; notes: string }
export type RawChange =
  | ({ kind: 'add' | 'edit' } & ContactFields)
  | { kind: 'delete' | 'restore' }
  | { kind: 'language'; language: Language }
  | { kind: 'bookmark'; value: boolean }
  | { kind: 'assign'; assigned: string | null; ticket: string | null; version: number | null }
  | { kind: 'promote'; email: string }

export async function manageRaw(org: string, id: string | null, revision: number | null, change: RawChange) {
  try {
    if (!change || !['add','edit','delete','restore','promote','language','bookmark','assign'].includes(change.kind) ||
        (change.kind === 'add' ? id !== null || revision !== null : !uuid(id) || !Number.isSafeInteger(revision)))
      throw new TicketError('Refresh the contact and try again.')
    if (change.kind === 'language' && !['BG','INT'].includes(change.language))
      throw new TicketError('Choose BG or INT.')
    if (change.kind === 'promote' && !validAddress(change.email))
      throw new TicketError('Add an email address before converting this contact.')
    if (change.kind === 'add' || change.kind === 'edit') {
      if (!line(change.name,160) || !line(change.company,500) || !line(change.phone,80) ||
          !line(change.website,2048) || !line(change.email,254) || (change.email && !validAddress(change.email)) ||
          (!change.name && !change.company && !change.email) ||
          typeof change.need !== 'string' || change.need.length > 4000 || typeof change.notes !== 'string' ||
          change.notes.length > 8000 || (change.notes + change.need).includes('\0'))
        throw new TicketError('Enter a name, company or email and check the contact details.')
    }
    const { db, me, allowed } = await access(org)
    if (change.kind === 'assign') {
      const { assigned, ticket, version } = change
      if ((assigned !== null && !uuid(assigned)) || (ticket === null ? version !== null :
          !uuid(ticket) || !assigned || !Number.isSafeInteger(version))) throw new TicketError('Check the assignee and refresh the list.')
      const saved: string = checked(await db.rpc('gms_raw_assign', {
        p_org: org, p_actor: me, p_lead: id, p_revision: revision, p_cmd: { assigned, ticket, version }
      }))
      return { ok: true as const, id: saved }
    }
    if (change.kind === 'bookmark') {
      if (typeof change.value !== 'boolean') throw new TicketError('Invalid bookmark.')
      const saved: string = checked(await db.rpc('gms_raw_bookmark', {
        p_org: org, p_actor: me, p_lead: id, p_revision: revision, p_value: change.value
      }))
      return { ok: true as const, id: saved }
    }
    if (change.kind === 'promote' && !await allowed('clients')) throw new TicketError('Clients access required.')
    const result: string = checked(await db.rpc('gms_raw_manage', {
      p_org: org, p_actor: me, p_lead: id, p_revision: revision, p_cmd: change
    }))
    revalidatePath('/tickets', 'layout')
    if (change.kind === 'promote') {
      revalidatePath('/clients', 'layout')
      revalidatePath('/dashboard')
    }
    return { ok: true as const, id: result }
  } catch (e) { return failure(e) }
}
