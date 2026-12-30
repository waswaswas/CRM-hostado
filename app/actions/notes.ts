'use server'

import { createClient } from '@/lib/supabase/server'
import { canUseClientActivity } from '@/lib/client-activity'
import { revalidatePath } from 'next/cache'
import { getCurrentOrganizationId } from './organizations'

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

  if (!await canUseClientActivity(supabase, organizationId, user.id, data.client_id)) {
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

  if (!await canUseClientActivity(supabase, organizationId, user.id, clientId)) {
    return []
  }

  // The authenticated session and hostado_private_item RLS select only this author's notes.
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

  return data || []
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
