'use client'

import { useState, useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

export function Avatar({ name }: { name: string }) {
  const words = name.split('@')[0].replace(/[._-]/g, ' ').trim().split(/\s+/)
  return <span aria-hidden className={'tk-avatar tone' + (name.charCodeAt(0) % 5)}>
    {(words[0]?.slice(0, 1) + (words[1]?.slice(0, 1) || words[0]?.slice(1, 2))).toUpperCase()}
  </span>
}

export function Popup({ title, children, close, wide }: { wide?: boolean; title: string; children: ReactNode; close: () => void }) {
  // Keep the dialog outside the size container, including in Safari.
  const [target, setTarget] = useState<HTMLElement | null>(null)
  useEffect(() => { setTarget(document.body) }, [])
  if (!target) return null
  return createPortal(<Dialog open onOpenChange={v => { if (!v) close() }}>
    <DialogContent className={wide ? 'tk-pop sm:max-w-[680px]' : 'tk-pop sm:max-w-[540px]'}>
      <div className="tk-row">
        <DialogTitle>{title}</DialogTitle>
        <button type="button" className="tk-icon" aria-label="Close dialog" onClick={close}><X size={18} /></button>
      </div>
      {children}
    </DialogContent>
  </Dialog>, target)
}
