import { TicketPage } from '@/components/tickets/ticket-page'

export default async function Page({ searchParams }: { searchParams: Promise<{ client_id?: string }> }) {
  return <TicketPage clientId={(await searchParams).client_id} />
}
