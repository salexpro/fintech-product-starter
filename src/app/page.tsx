import React from 'react'
import Image from 'next/image'

import AcmeMark from '~icons/acme-mark.svg'
import acmeMarkUrl from '~icons/acme-mark.svg?url'

const Home = () => {
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-16">
      <AcmeMark width={32} height={32} className="text-brand" aria-hidden />
      <h1 className="text-h1">Fintech Product Starter</h1>
      <p className="text-body-lg text-fg-muted">
        Work in progress: being rebuilt into a fintech product starter.
      </p>
      <Image src={acmeMarkUrl} alt="" width={16} height={16} />
    </div>
  )
}

export default Home
