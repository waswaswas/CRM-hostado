import 'server-only'
import type { createClient } from '@/lib/supabase/server'
import { getHostadoOrganizationId } from '@/app/actions/organizations'

type DB = Awaited<ReturnType<typeof createClient>>

// Use the authenticated client throughout. An organization cookie is never
// sufficient to grant access to another person's client activity.
export async function sharesHostadoClients(db: DB, org: string, user: string) {
  if (await getHostadoOrganizationId() !== org) return false
  const { data } = await db.from('organization_members').select('role')
    .eq('organization_id', org).eq('user_id', user).eq('is_active', true).maybeSingle()
  return data?.role === 'admin' || data?.role === 'owner'
}

export async function canUseClientActivity(db: DB, org: string, user: string, id: string) {
  const { data } = await db.from('clients').select('owner_id')
    .eq('id', id).eq('organization_id', org).eq('is_deleted', false).maybeSingle()
  return !!data && (data.owner_id === user || await sharesHostadoClients(db, org, user))
}
