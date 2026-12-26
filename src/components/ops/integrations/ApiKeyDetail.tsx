'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { StatusPill } from '@acme/ui'
import { formatTime } from '~components/ops/format'
import {
  API_KEY_OVERLAPS,
  API_KEY_SCOPE_LABELS,
  SECRET_OVERLAP_LABELS,
} from '~domain/integrations/api-keys'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { Fact, Facts, Section } from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { api } from '~lib/api/client'

import {
  apiKeyQueryOptions,
  KEY_STATE_PILLS,
  type ApiKey,
} from './integrations-query'
import { SecretOnce } from './SecretOnce'

const ROTATE = '/api/ops/v1/api-keys/{keyId}/rotate'
const REVOKE = '/api/ops/v1/api-keys/{keyId}/revoke'

const OVERLAPS = API_KEY_OVERLAPS.map((value) => ({
  value,
  label: SECRET_OVERLAP_LABELS[value],
}))

type KeyRecord = ApiKey & { auditTrail: unknown }

function KeyActions({
  apiKey,
  headingId,
  onSecret,
}: {
  apiKey: ApiKey
  headingId: string
  onSecret: (secret: string | null) => void
}) {
  const queryClient = useQueryClient()
  const detail = apiKeyQueryOptions(apiKey.id)
  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const done = async (next: ApiKey) => {
    queryClient.setQueryData(detail.queryKey, (was: KeyRecord | undefined) =>
      was ? { ...was, ...next } : was
    )
    // The answer has no trail, and the page shows one
    await refetch()
  }

  return (
    <OpsActions
      record={apiKey}
      refetch={refetch}
      focusOnClose={headingId}
      permission="ops:integrations:manage"
      readOnlyMessage="Your role can look at keys but cannot change them."
      actions={[
        opsAction({
          id: 'rotate',
          label: 'Rotate',
          description:
            'Gives it a new secret. The old one keeps working for as long as you choose, so the system that uses it can move over.',
          variant: 'outline',
          gate: apiKey.actions.rotate,
          operationId: 'rotateApiKey',
          confirm: {
            title: 'Give this key a new secret?',
            description:
              'The new secret is shown once. Choose how long the old one keeps working, so the system that uses it can move over.',
            confirmLabel: 'Rotate',
            note: {
              label: 'The old secret',
              placeholder: 'Choose how long',
              options: OVERLAPS,
              missing: 'Choose how long the old secret keeps working.',
            },
          },
          send: async ({ expectedVersion, note }, header) => {
            const { data } = await api.POST(ROTATE, {
              params: { path: { keyId: apiKey.id }, header },
              body: { expectedVersion, overlap: note },
            })
            if (!data) throw new Error('No answer')
            return data
          },
          answerHoldsSecret: true,
          onDone: async (result) => {
            onSecret(result.secret)
            await done(result.key)
          },
          success: 'The key has a new secret. It is shown below, once.',
        }),
        opsAction({
          id: 'revoke',
          label: 'Revoke',
          description:
            'It stops working at once, with every secret it has. This cannot be undone.',
          variant: 'danger',
          gate: apiKey.actions.revoke,
          operationId: 'revokeApiKey',
          confirm: {
            title: 'Revoke this key?',
            description:
              'It stops working at once, with every secret it has. This cannot be undone.',
            confirmLabel: 'Revoke',
            tone: 'danger',
          },
          send: async (body, header) => {
            const { data } = await api.POST(REVOKE, {
              params: { path: { keyId: apiKey.id }, header },
              body,
            })
            if (!data) throw new Error('No answer')
            return data
          },
          onDone: done,
          success: 'Revoked. The key opens nothing from now on.',
        }),
      ]}
    />
  )
}

/** Whether it opens anything, and when it last did, in a sentence. */
function standingOf(apiKey: ApiKey): string {
  if (apiKey.state !== 'active') return 'It opens nothing any more.'
  return apiKey.lastUsedAt
    ? `Last used ${formatTime(apiKey.lastUsedAt)}.`
    : 'It has not been used yet.'
}

function KeyView({ apiKey }: { apiKey: KeyRecord }) {
  const headingId = useId()
  const [secret, setSecret] = useState<string | null | undefined>(undefined)
  const trail = apiKey.auditTrail as Parameters<typeof AuditTrail>[0]['trail']
  // The buttons stay on the page after one was pressed, with the answer
  const [wasActive] = useState(apiKey.state === 'active')

  return (
    <>
      <RecordHeader
        title={`API key, ${apiKey.name}`}
        status={<StatusPill {...KEY_STATE_PILLS[apiKey.state]} />}
      >
        {standingOf(apiKey)}
      </RecordHeader>
      <RecordLayout
        aside={
          <Section title="Key">
            <Facts>
              <Fact label="Starts with">
                <code>{apiKey.prefix}</code>
              </Fact>
              <Fact label="May read">
                {apiKey.scopes
                  .map((scope) => API_KEY_SCOPE_LABELS[scope])
                  .join(', ')}
              </Fact>
              <Fact label="Made by">
                {apiKey.createdBy.name ?? apiKey.createdBy.id}
              </Fact>
              <Fact label="Made" at={apiKey.createdAt} />
              {apiKey.expiresAt ? (
                <Fact label="Expires" at={apiKey.expiresAt} />
              ) : (
                <Fact label="Expires">Never</Fact>
              )}
              <Fact label="Revoked" at={apiKey.revokedAt} />
              <Fact label="Old secret until" at={apiKey.previousValidUntil} />
            </Facts>
          </Section>
        }
        past={<AuditTrail trail={trail} />}
      >
        {wasActive && (
          <ActionsSection title="What to do" headingId={headingId}>
            <KeyActions
              apiKey={apiKey}
              headingId={headingId}
              onSecret={setSecret}
            />
            {secret !== undefined && (
              <SecretOnce label={`The key ${apiKey.prefix}`} secret={secret} />
            )}
          </ActionsSection>
        )}
      </RecordLayout>
    </>
  )
}

/** One API key: what it may read, when it was used, and its actions. */
export function ApiKeyDetail({ keyId }: { keyId: string }) {
  const query = useQuery(apiKeyQueryOptions(keyId))
  return (
    <RecordPage
      query={query}
      noun="key"
      back={{ href: '/ops/integrations', label: 'All integrations' }}
    >
      {(apiKey) => <KeyView apiKey={apiKey} />}
    </RecordPage>
  )
}
