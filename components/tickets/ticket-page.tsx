import Link from 'next/link'
import { board, TicketError } from '@/lib/tickets/server'
import { TicketWorkspace } from './workspace'

export async function TicketPage({ id, clientId }: { id?: string; clientId?: string }) {
  try {
    const data = await board(id, clientId)
    return <TicketWorkspace key={[data.organization, id, clientId].join('/')} data={data} />
  } catch (e) {
    return <div role="alert" className="rounded-lg border bg-card p-6">
      <h1 className="text-xl font-semibold">Tickets unavailable</h1>
      <p className="my-3">
        {e instanceof TicketError ? e.message : 'Could not load the workspace. Check the Tickets migration and server configuration.'}
      </p>
      <Link href={id ? '/tickets' : '/dashboard'} className="text-primary">{id ? 'All tickets' : 'Dashboard'}</Link>
    </div>
  }
}
