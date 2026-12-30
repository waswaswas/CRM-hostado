'use server'

import { createClient } from '@/lib/supabase/server'
import { InteractionType, InteractionDirection } from '@/types/database'
import { canUseClientActivity } from '@/lib/client-activity'
import { revalidatePath } from 'next/cache'
import { getCurrentOrganizationId } from './organizations'

export async function createInteraction(data: {
  client_id: string
  type: InteractionType
  direction?: InteractionDirection
  date: string
  duration_minutes?: number
  subject?: string
  notes?: string
  email_id?: string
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

  const { data: interaction, error } = await supabase
    .from('interactions')
    .insert({
      client_id: data.client_id,
      type: data.type,
      direction: data.direction,
      duration_minutes: data.duration_minutes,
      subject: data.subject,
      notes: data.notes,
      email_id: data.email_id,
      organization_id: organizationId,
      date: new Date(data.date).toISOString(),
    })
    .select()
    .single()

  if (error) {
    throw new Error(error.message)
  }

  revalidatePath(`/clients/${data.client_id}`)
  return interaction
}

export async function getInteractionsForClient(clientId: string) {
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

  const { data, error } = await supabase
    .from('interactions')
    .select('*')
    .eq('client_id', clientId)
    .eq('organization_id', organizationId)
    .order('date', { ascending: false })

  if (error) {
    throw new Error(error.message)
  }

  return data || []
}

export async function deleteInteraction(id: string, clientId: string) {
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
    .from('interactions')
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
