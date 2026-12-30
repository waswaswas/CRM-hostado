'use client'

import { useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ReplyCheck } from './reply-check'
import { Desk } from './desk'
import type { Board } from '@/lib/tickets/model'
import { listLeads, manageRaw, startLead } from '@/app/actions/dotbot'
import { changeTemplate } from '@/app/actions/outreach-templates'
import { updateTicket } from '@/app/actions/tickets'
import { useOrganization } from '@/lib/organization-context'

export function TicketWorkspace({ data, leadMode, replyCheck }: { data: Board; replyCheck?: boolean; leadMode: 'preview' | 'enabled' | 'off' }) {
  const router = useRouter()
  const templateId = useSearchParams().get('template')
  // A reload after sending should not prefill a second copy of this draft.
  useEffect(() => {
    if (!templateId || !data.selected) return
    const url = new URL(window.location.href)
    url.searchParams.delete('template')
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
  }, [templateId, data.selected])
  const { currentOrganization } = useOrganization()
  if (currentOrganization && data.organization !== currentOrganization.id) return <button className="text-primary" onClick={() => window.location.assign('/tickets')}>Reload current organization</button>
  return <Desk
    board={data}
    api={{
      leadMode,
      replyControl: replyCheck ? <ReplyCheck org={data.organization} ticket={data.selected?.ticket.id} /> : null,
      templateId,
      changeTemplate: leadMode === 'enabled' ? changeTemplate : undefined,
      save: updateTicket,
      raw: leadMode === 'enabled' ? { listLeads, manageRaw, startLead } : undefined,
      refresh: () => router.refresh(),
      open: (id, template) => router.push(id ? '/tickets/' + id + (template ? '?template=' + encodeURIComponent(template) : '') : '/tickets')
    }} />
}
