import { notFound } from 'next/navigation'
import { ticketSession, dotbotMode } from '@/lib/tickets/server'
import { DotbotWorkspace } from '@/components/tickets/dotbot/workspace'

export default async function Page() {
  const mode = dotbotMode()
  if (mode === 'off') notFound()
  const session = await ticketSession()
  return <DotbotWorkspace key={session.org} org={session.org} preview={mode === 'preview'} />
}
