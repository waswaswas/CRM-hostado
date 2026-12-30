'use server'

import { revalidatePath } from 'next/cache'
import { uuid } from '@/lib/tickets/model'
import { checkDraft, templateLimit, type TemplateChange } from '@/lib/tickets/templates'
import { cleanSignature } from '@/lib/tickets/signature'
import { checked, dotbotMode, ticketSession, TicketError } from '@/lib/tickets/server'

export async function changeTemplate(org: string, profile: string, change: TemplateChange) {
  try {
    if (dotbotMode() !== 'enabled' || !uuid(org) || !change || !['add','edit','delete'].includes(change.kind))
      throw new TicketError('Invalid template request.')
    const { db, me, allowed } = await ticketSession(org)
    if (me !== profile) throw new TicketError('The active profile has changed. Reload Outreach.')
    const scope = { organization_id: org, owner_id: me }
    if (change.kind !== 'add' && (!uuid(change.id) || !Number.isSafeInteger(change.revision)))
      throw new TicketError('Refresh your templates.')
    const table = () => db.from('outreach_templates')
    const stale = 'This template changed. Refresh before trying again.'
    if (change.kind === 'delete') {
      const row = checked(await table().delete().match(scope).eq('id',change.id)
        .eq('revision',change.revision).select('id').maybeSingle())
      if (row?.id !== change.id) throw new TicketError(stale)
    } else {
      const error = checkDraft(change.draft)
      if (error) throw new TicketError(error)
      const { name, language, subject, body } = change.draft
      const signature_id = change.draft.signature_id ?? null
      const signature_html = change.draft.signature_html ?? null
      if (signature_id !== null && (!uuid(signature_id) || !await allowed('email') ||
          !checked(await db.from('email_signatures').select('id').match(scope).eq('id',signature_id).maybeSingle())))
        throw new TicketError('Choose a signature from your profile.')
      if (signature_html !== null && !cleanSignature(signature_html).html)
        throw new TicketError('This signature contains no supported HTML content.')
      const fields = { name: name.trim(), language, subject: subject.trim(), body: body.trim(), signature_id, signature_html }
      const write = async () => {
        if (change.kind === 'edit') return table().update({ ...fields, revision: change.revision + 1 })
          .match(scope).eq('id', change.id).eq('revision', change.revision).select('id').maybeSingle()
        const used = checked(await table().select('slot').match(scope)) || []
        const slot = Array.from({ length: templateLimit }, (_,i) => i + 1).find(n => !used.some(row => row.slot === n))
        if (!slot) throw new TicketError('You have five templates. Edit or delete one first.')
        return table().insert({ ...scope, slot, ...fields }).select('id').single()
      }
      const result = await write()
      if (result.error?.code === '23505') throw new TicketError('Choose a unique template name or refresh your list.')
      const saved = checked(result)
      if (!saved?.id || (change.kind === 'edit' && saved.id !== change.id)) throw new TicketError(stale)
    }
    revalidatePath('/tickets', 'layout')
    return { ok: true as const }
  } catch (e) {
    return { ok: false as const, message: e instanceof TicketError ? e.message : 'Could not save your templates. Refresh to check the latest version.' }
  }
}
