import { requireFeatureAccess } from '@/app/actions/organizations'
import { AppLayout } from '@/components/layout/app-layout'

export default async function TicketLayout({ children }: { children: React.ReactNode }) {
  await requireFeatureAccess('tickets')
  return <AppLayout>{children}</AppLayout>
}
