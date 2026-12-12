export default function Loading() {
  return <div role="status" className="space-y-4 animate-pulse">
    <span className="sr-only">Loading tickets</span>
    <div className="h-9 w-36 rounded-lg bg-muted" />
    <div className="h-96 rounded-xl border bg-card" />
  </div>
}
