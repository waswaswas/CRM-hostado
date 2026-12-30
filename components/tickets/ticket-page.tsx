import Link from 'next/link'
import { getHostadoOrganizationId } from '@/app/actions/organizations'
import { board, TicketError, dotbotMode } from '@/lib/tickets/server'
import { TicketWorkspace } from './workspace'

export async function TicketPage({ id }: { id?: string }) {
  try {
    const mode = dotbotMode()
    const data = await board(id, mode === 'enabled')
    const replyCheck = mode === 'enabled' && data.canSend && !!process.env.IMAP_HOST &&
      await getHostadoOrganizationId().catch(() => null) === data.organization
    return <TicketWorkspace replyCheck={replyCheck} key={[data.organization, data.me, id].join('/')} data={data} leadMode={mode} />
  } catch (e) {
    return <div role="alert" className="rounded-lg border bg-card p-6">
      <h1 className="text-xl font-semibold">Outreach unavailable</h1>
      <p className="my-3">
        {e instanceof TicketError ? e.message : 'Could not load the workspace. Check the Outreach migration and server configuration.'}
      </p>
      <Link href={id ? '/tickets' : '/dashboard'} className="text-primary">{id ? 'All tickets' : 'Dashboard'}</Link>
    </div>
  }
}
