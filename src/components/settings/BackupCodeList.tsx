'use client'

import { Check, Copy, Download } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@acme/ui'
import { siteConfig } from '~lib/site'

import { useLeaveWarning } from './use-leave-warning'

/** The codes as a file that says what they are, for whoever finds it later. */
const asFile = (codes: readonly string[]) =>
  [
    `Backup codes for ${siteConfig.brand}`,
    'Each one signs you in once, with your password, instead of the code of your authenticator app.',
    '',
    ...codes,
    '',
  ].join('\n')

function download(codes: readonly string[]) {
  const url = URL.createObjectURL(
    new Blob([asFile(codes)], { type: 'text/plain' })
  )
  const link = document.createElement('a')
  link.href = url
  link.download = `${siteConfig.brand.toLowerCase()}-backup-codes.txt`
  link.click()
  URL.revokeObjectURL(url)
}

/**
 * New backup codes, on the only screen that ever shows them. The person says
 * that they have saved them before the screen goes on.
 */
export function BackupCodeList({
  codes,
  onSaved,
}: {
  codes: readonly string[]
  onSaved: () => void
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [isSaved, setIsSaved] = useState(false)
  useLeaveWarning(
    !isSaved,
    'You have not said that your backup codes are saved, and we cannot show them again. Leave this page all the same?'
  )
  // The codes take the place of what the person has just pressed
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'))
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 ref={heading} tabIndex={-1} className="text-label outline-none">
          Save your backup codes
        </h3>
        <p className="text-body-sm text-fg-muted">
          If you lose your phone, each one signs you in once, with your
          password. Keep them somewhere that is not your phone. We cannot show
          them again.
        </p>
      </div>
      <ul
        aria-label="Backup codes"
        className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-control border border-border-strong bg-surface-muted px-4 py-3 font-mono text-body-sm text-fg"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void copy()}>
          {status === 'copied' ? <Check aria-hidden /> : <Copy aria-hidden />}
          Copy all
        </Button>
        <Button variant="outline" onClick={() => download(codes)}>
          <Download aria-hidden />
          Download
        </Button>
      </div>
      <p aria-live="polite" className="sr-only">
        {status === 'copied' && 'Copied'}
        {status === 'failed' && 'Copy failed. Select the codes and copy them.'}
      </p>
      <Button
        className="self-start"
        onClick={() => {
          setIsSaved(true)
          onSaved()
        }}
      >
        I have saved them
      </Button>
    </div>
  )
}
