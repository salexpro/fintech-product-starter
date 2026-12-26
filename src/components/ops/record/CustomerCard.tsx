import { Badge, ShortId } from '@acme/ui'
import { breakable } from '~components/ops/Code'
import { customerHref, CustomerName } from '~components/ops/list-parts'

import { Fact, Facts, MoreLink, Section } from './parts'

const STATUS_LABELS = {
  active: 'Active',
  restricted: 'Frozen',
  closed: 'Closed',
} as const

export interface CustomerFacts {
  id: string
  name: string | null
  email: string | null
  /** The approved legal name of a business. */
  businessName?: string | null
  /** Left out where the page is not told. */
  status?: keyof typeof STATUS_LABELS
  /** Whether their identity, or their business, is verified. */
  verified?: boolean
}

/** What to call them: a business by its name, a person by theirs. */
export const customerTitle = (
  customer: Pick<CustomerFacts, 'name' | 'businessName'>
): string | null => customer.businessName ?? customer.name

/**
 * The customer of a record that says what they are called beside who they
 * are. Where the two differ it is a business, and the person applied for it.
 */
export const namedCustomer = <Facts extends CustomerFacts>(
  customer: Facts,
  calledAs: string | null
): Facts => ({
  ...customer,
  businessName: calledAs === customer.name ? null : calledAs,
})

/**
 * Whose record it is, on every page of one: the name, which leads to the page
 * of the customer, what tells this person from another of the same name, and
 * the way to more of the same. An account that is not active is what most
 * decisions turn on, so it stands out.
 */
export function CustomerCard({
  customer,
  more,
}: {
  customer: CustomerFacts
  /** More of what the page is about: "All their transfers". */
  more?: { href: string; label: string }
}) {
  const { businessName } = customer
  const name = customerTitle(customer)
  return (
    <Section title="Customer">
      <Facts>
        {/* Not every reader is told what they are called */}
        {name !== null && (
          <Fact label={businessName ? 'Business' : 'Name'}>
            <CustomerName id={customer.id} name={name} />
          </Fact>
        )}
        {businessName && <Fact label="Applicant">{customer.name}</Fact>}
        {customer.email && (
          <Fact label="Email">{breakable(customer.email)}</Fact>
        )}
        {customer.status && (
          <Fact label="Account">
            {customer.status === 'active' ? (
              STATUS_LABELS.active
            ) : (
              <Badge tone="warning" size="sm">
                {STATUS_LABELS[customer.status]}
              </Badge>
            )}
          </Fact>
        )}
        {customer.verified !== undefined && (
          <Fact label="Identity">
            {customer.verified ? (
              'Verified'
            ) : (
              <Badge tone="warning" size="sm">
                Not verified
              </Badge>
            )}
          </Fact>
        )}
        <Fact label="Customer id">
          <ShortId value={customer.id} label="customer id" />
        </Fact>
      </Facts>
      {/* Without a name, nothing else here leads to them */}
      {name === null && (
        <MoreLink href={customerHref(customer.id)}>Open the customer</MoreLink>
      )}
      {more && <MoreLink href={more.href}>{more.label}</MoreLink>}
    </Section>
  )
}
