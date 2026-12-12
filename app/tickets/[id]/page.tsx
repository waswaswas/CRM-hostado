import { TicketPage } from '@/components/tickets/ticket-page'

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <TicketPage id={(await params).id} />
}
