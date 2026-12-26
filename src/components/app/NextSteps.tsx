import { Card, CardTitle, InfoList, InfoRow, Timeline } from '@acme/ui'

export interface NextStep {
  title: string
  description?: string
}

/**
 * What will happen once the form beside it is sent, and the bounds of one
 * such request. The steps are grey, as every step that is still to come.
 */
export function NextSteps({
  steps,
  facts,
}: {
  steps: readonly NextStep[]
  /** The smallest, the largest, the fee: short words for each. */
  facts: readonly { label: string; value: string }[]
}) {
  return (
    <Card padding="none" className="gap-5 p-5 sm:p-6">
      <CardTitle as="h2">What happens next</CardTitle>
      <Timeline
        steps={steps.map((step, index) => ({
          id: String(index),
          title: step.title,
          description: step.description,
          tone: 'upcoming',
        }))}
      />
      <InfoList className="border-t border-border pt-5">
        {facts.map(({ label, value }) => (
          <InfoRow key={label} label={label} value={value} numeric />
        ))}
      </InfoList>
    </Card>
  )
}
