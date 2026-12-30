'use client'

import { useRouter } from 'next/navigation'
import { Desk } from './desk'
import type { Board } from '@/lib/tickets/model'
import { listLeads, manageRaw, startLead } from '@/app/actions/dotbot'
import { updateTicket } from '@/app/actions/tickets'
import { useOrganization } from '@/lib/organization-context'

export function TicketWorkspace({ data, leadMode }: { data: Board; leadMode: 'preview' | 'enabled' | 'off' }) {
  const router = useRouter()
  const { currentOrganization } = useOrganization()
  if (currentOrganization && data.organization !== currentOrganization.id) return <button className="text-primary" onClick={() => window.location.assign('/tickets')}>Reload current organization</button>
  return <Desk
    board={data}
    api={{
      leadMode,
      save: updateTicket,
      raw: leadMode === 'enabled' ? { listLeads, manageRaw, startLead } : undefined,
      refresh: () => router.refresh(),
      open: id => router.push(id ? '/tickets/' + id : '/tickets')
    }} />
}
