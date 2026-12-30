'use client'

import { useOrganization } from '@/lib/organization-context'
import { listLeads, saveLeads, startLead } from '@/app/actions/dotbot'
import { Leads } from './leads'

export function DotbotWorkspace({ org, preview }: { org: string; preview: boolean }) {
  const { currentOrganization } = useOrganization()
  if (currentOrganization && currentOrganization.id !== org) {
    return <a href="/tickets/leads">Reload current organization</a>
  }
  return <Leads org={org} api={preview ? undefined : { listLeads, saveLeads, startLead }} />
}
