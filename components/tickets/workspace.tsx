'use client'

import { useRouter } from 'next/navigation'
import { Desk } from './desk'
import type { Board } from '@/lib/tickets/model'
import { ticketContacts, updateTicket } from '@/app/actions/tickets'
import { useOrganization } from '@/lib/organization-context'

export function TicketWorkspace({ data }: { data: Board }) {
  const router = useRouter()
  const { currentOrganization } = useOrganization()
  if (currentOrganization && data.organization !== currentOrganization.id) return <button className="text-primary" onClick={() => window.location.assign('/tickets')}>Reload current organization</button>
  return <Desk
    board={data}
    api={{
      save: updateTicket,
      search: ticketContacts,
      refresh: () => router.refresh(),
      open: id => router.push(id ? '/tickets/' + id : '/tickets')
    }} />
}
