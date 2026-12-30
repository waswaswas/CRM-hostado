'use server'

import { createClient } from '@/lib/supabase/server'
import type { ClientNote } from '@/types/database'
import { revalidatePath } from 'next/cache'
import { getCurrentOrganizationId, hasFeaturePermission, isHostadoOrganization } from './organizations'

type DB = Awaited<ReturnType<typeof createClient>>

// Client notes follow Clients access in Hostado. Other organizations keep
// their previous client-owner check. Quick notes use a separate user table.
async function canUseClientNotes(db: DB, org: string, user: string, clientId: string) {
  const { data: client } = await db.from('clients').select('owner_id')
    .eq('organization_id', org).eq('id', clientId).eq('is_deleted', false).maybeSingle()
  if (!client) return false
  if (await isHostadoOrganization(org)) return hasFeaturePermission(org, 'clients')
  return client.owner_id === user
}

export async function createNote(data: {
  client_id: string
  content: string
  pinned?: boolean
}) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    throw new Error('Not authenticated')
  }

  const organizationId = await getCurrentOrganizationId()
  if (!organizationId) {
    throw new Error('No organization selected')
  }

  if (!await canUseClientNotes(supabase, organizationId, user.id, data.client_id)) {
    throw new Error('Client not found')
  }

  const { data: note, error } = await supabase
    .from('client_notes')
    .insert({
      client_id: data.client_id,
      content: data.content,
      organization_id: organizationId,
      pinned: data.pinned || false,
    })
    .select()
    .single()

  if (error) {
    throw new Error(error.message)
  }

  revalidatePath(`/clients/${data.client_id}`)
  return note
}

export async function getNotesForClient(clientId: string) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return []
  }

  const organizationId = await getCurrentOrganizationId()
  if (!organizationId) {
    return []
  }

  if (!await canUseClientNotes(supabase, organizationId, user.id, clientId)) {
    return []
  }

  const { data, error } = await supabase
    .from('client_notes')
    .select('*')
    .eq('client_id', clientId)
    .eq('organization_id', organizationId)
    .order('pinned', { ascending: false })
    .order('created_at', { ascending: false })

  if (error) {
    throw new Error(error.message)
  }

  // The author trigger only sets author_id in Hostado. The RLS policies also
  // enforce this rule on update, pin and delete, regardless of UI state.
  return (data || []).map((note: ClientNote & { author_id: string | null }) => ({
    ...note,
    can_edit: note.author_id == null || note.author_id === user.id,
  }))
}

export async function updateNote(id: string, clientId: string, content: string) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    throw new Error('Not authenticated')
  }

  const organizationId = await getCurrentOrganizationId()
  if (!organizationId) {
    throw new Error('No organization selected')
  }

  const { error } = await supabase
    .from('client_notes')
    .update({ content })
    .eq('id', id)
    .eq('client_id', clientId)
    .eq('organization_id', organizationId)
    .select('id')
    .single()

  if (error) {
    throw new Error(error.message)
  }

  revalidatePath(`/clients/${clientId}`)
}

export async function toggleNotePin(id: string, clientId: string, pinned: boolean) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    throw new Error('Not authenticated')
  }

  const organizationId = await getCurrentOrganizationId()
  if (!organizationId) {
    throw new Error('No organization selected')
  }

  const { error } = await supabase
    .from('client_notes')
    .update({ pinned })
    .eq('id', id)
    .eq('client_id', clientId)
    .eq('organization_id', organizationId)
    .select('id')
    .single()

  if (error) {
    throw new Error(error.message)
  }

  revalidatePath(`/clients/${clientId}`)
}

export async function deleteNote(id: string, clientId: string) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    throw new Error('Not authenticated')
  }

  const organizationId = await getCurrentOrganizationId()
  if (!organizationId) {
    throw new Error('No organization selected')
  }

  const { error } = await supabase
    .from('client_notes')
    .delete()
    .eq('id', id)
    .eq('client_id', clientId)
    .eq('organization_id', organizationId)
    .select('id')
    .single()

  if (error) {
    throw new Error(error.message)
  }

  revalidatePath(`/clients/${clientId}`)
}
