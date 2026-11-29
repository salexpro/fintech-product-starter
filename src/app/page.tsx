import React from 'react'
import Image from 'next/image'

import AcmeMark from '~icons/acme-mark.svg'
import acmeMarkUrl from '~icons/acme-mark.svg?url'

const Home = () => {
  return (
    <div>
      <AcmeMark width={32} height={32} aria-hidden />
      <h1>Fintech Product Starter</h1>
      <p>Work in progress: being rebuilt into a fintech product starter.</p>
      <Image src={acmeMarkUrl} alt="" width={16} height={16} />
    </div>
  )
}

export default Home
