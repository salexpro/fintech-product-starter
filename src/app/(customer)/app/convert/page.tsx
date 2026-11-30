import { z } from 'zod'

import { Typography } from '@acme/ui'
import { ConvertPanel } from '~components/convert/ConvertPanel'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Convert',
  path: '/app/convert',
  noIndex: true,
})

export default async function ConvertPage({
  searchParams,
}: PageProps<'/app/convert'>) {
  const { conversion } = await searchParams
  const shown = z.uuid().safeParse(conversion)

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Convert
        </Typography>
        <Typography tone="muted">
          Turn dollars into ACUSD, the stablecoin, or ACUSD back into dollars.
          One to one, with no fee.
        </Typography>
      </div>
      <ConvertPanel initialConversionId={shown.success ? shown.data : null} />
    </div>
  )
}
