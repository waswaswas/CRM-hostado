'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ticketsForClient } from '@/app/actions/tickets'
import type { Ticket } from '@/lib/tickets/model'
import { State } from './desk'

export function ClientTickets({ clientId }: { clientId: string }) {
  const [tickets, setTickets] = useState<Ticket[]>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    ticketsForClient(clientId).then(rows => { if (active) setTickets(rows) }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [clientId])
  return <div className="rounded-lg border bg-card px-4 py-3">
    <div className="flex items-center justify-between py-2">
      <b>Tickets</b>
      <Link href={'/tickets?client_id=' + clientId} className="text-sm text-primary">+ New ticket</Link>
    </div>
    {tickets?.map(t => <Link className="flex items-center justify-between gap-3 border-t py-4 text-sm hover:text-primary" key={t.id} href={'/tickets/' + t.id}>
      <span className="truncate">#{t.number} · {t.subject}</span>
      <State value={t.status} />
    </Link>)}
    {!tickets?.length && <p className="text-sm text-muted-foreground py-3">
      {failed ? 'Could not load tickets.' : !tickets ? 'Loading…' : 'No conversations yet.'}
    </p>}
  </div>
}
