import { timingSafeEqual } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { uuid } from '@/lib/tickets/model'
import { checked, dotbotMode } from '@/lib/tickets/server'
import { collectReplies } from '@/lib/tickets/reply-inbox'

export const runtime = 'nodejs'
export const maxDuration = 60

// Coalesce overlapping runs within one instance. Event IDs deduplicate across instances and the UI.
let running: Promise<number> | undefined

function response(status: number, count?: number) {
  return Response.json({ ok:status === 200, count }, { status, headers:{'Cache-Control':'no-store'} })
}

async function sync() {
  const db = createAdminClient()
  if (!db) throw new Error('inbox_database')
  // Only Hostado owns the server IMAP mailbox. No session cookies or request parameters are trusted here.
  const owner = checked(await db.from('organizations').select('id')
    .eq('slug','hostado').eq('is_active',true).maybeSingle())
  if (!uuid(owner?.id)) throw new Error('inbox_organization')
  return collectReplies({ db, org:owner.id, scheduled:true })
}

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || secret.length < 16 || /\s/.test(secret)) return response(503)
  const expected = Buffer.from('Bearer ' + secret)
  const supplied = Buffer.from(request.headers.get('authorization') || '')
  if (expected.length !== supplied.length || !timingSafeEqual(expected,supplied)) return response(401)
  if (process.env.VERCEL_ENV !== 'production' ||
      (process.env.VERCEL_TARGET_ENV && process.env.VERCEL_TARGET_ENV !== 'production') ||
      dotbotMode() !== 'enabled') return response(403)

  try {
    running ??= sync().finally(() => { running = undefined })
    return response(200, await running)
  } catch {
    // Don't log provider messages, addresses, headers, credentials, or database errors with row details.
    console.error('[Outreach] Scheduled inbox check failed')
    return response(503)
  }
}
