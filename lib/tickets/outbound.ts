import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { isSuppressed } from './server'

export async function checkOutbound(org: string, recipients: string[]) {
  const db = createAdminClient()
  if (!db || !org) throw new Error('Unable to verify recipient preferences.')
  if (await isSuppressed(db, org, recipients)) throw new Error('A recipient has opted out of sales email.')
}
