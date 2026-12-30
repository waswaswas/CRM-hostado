'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { MailCheck } from 'lucide-react'
import { checkOutreachReplies } from '@/app/actions/outreach-replies'

export function ReplyCheck({ org, ticket }: { org: string; ticket?: string }) {
  const router = useRouter()
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message,setMessage] = useState('')
  const [failed,setFailed] = useState(false)
  const check = useCallback(async (manual = false) => {
    if (pending.current || (!manual && document.visibilityState !== 'visible')) return
    pending.current = true
    setBusy(true)
    try {
      const result = await checkOutreachReplies(org,ticket)
      if (!result.ok) throw new Error()
      setFailed(false)
      // A teammate may have imported a reply since the current conversation was loaded.
      router.refresh()
      if (result.count) setMessage(result.count === 1 ? 'New reply received' : result.count + ' new replies')
      else if (manual) setMessage('No new replies')
    } catch {
      setFailed(true)
      setMessage('')
    } finally {
      pending.current = false
      setBusy(false)
    }
  },[org,ticket,router])

  useEffect(() => {
    const run = () => { void check() }
    const start = setTimeout(run,500)
    const timer = setInterval(run,60000)
    document.addEventListener('visibilitychange',run)
    return () => {
      clearTimeout(start)
      clearInterval(timer)
      document.removeEventListener('visibilitychange',run)
    }
  },[check])
  useEffect(() => {
    if (!message) return
    const reset = setTimeout(() => setMessage(''),4000)
    return () => clearTimeout(reset)
  },[message])
  return <>
    <button type="button" className={'tk-secondary tk-check-mail' + (failed ? ' is-failed' : '')}
      title={failed ? 'Unable to check the Hostado inbox. Click to retry.' : 'Checks for new replies every minute while Outreach is visible.'}
      onClick={() => void check(true)} disabled={busy}>
      <MailCheck size={16} />{busy ? 'Checking…' : failed ? 'Retry inbox' : 'Check replies'}
    </button>
    {message && <div role="status" className="tk-notice">{message}</div>}
  </>
}
