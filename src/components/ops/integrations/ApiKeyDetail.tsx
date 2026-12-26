'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { InfoList, InfoRow, StatusPill, Typography } from '@acme/ui'
import { formatTime } from '~components/ops/format'
import {
  API_KEY_OVERLAPS,
  API_KEY_SCOPE_LABELS,
  SECRET_OVERLAP_LABELS,
} from '~domain/integrations/api-keys'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { Id, Section } from '~components/ops/orders/record-parts'
import { api } from '~lib/api/client'

import {
  apiKeyQueryOptions,
  KEY_STATE_PILLS,
  keyListsKey,
  type ApiKey,
} from './integrations-query'
import { RecordShell } from './RecordShell'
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
    await queryClient.invalidateQueries({ queryKey: keyListsKey })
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

function KeyView({ apiKey }: { apiKey: KeyRecord }) {
  const headingId = useId()
  const [secret, setSecret] = useState<string | null | undefined>(undefined)
  const trail = apiKey.auditTrail as Parameters<typeof AuditTrail>[0]['trail']

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Typography variant="h2" as="h1">
          {apiKey.name}
        </Typography>
        <StatusPill {...KEY_STATE_PILLS[apiKey.state]} />
      </div>

      <Section title="The key">
        <InfoList>
          <InfoRow label="Prefix" value={<Id>{apiKey.prefix}</Id>} />
          <InfoRow
            label="May read"
            value={apiKey.scopes
              .map((scope) => API_KEY_SCOPE_LABELS[scope])
              .join(', ')}
          />
          <InfoRow
            label="Made by"
            value={apiKey.createdBy.name ?? apiKey.createdBy.id}
          />
          <InfoRow label="Made" value={formatTime(apiKey.createdAt)} />
          <InfoRow
            label="Last used"
            value={apiKey.lastUsedAt ? formatTime(apiKey.lastUsedAt) : 'Never'}
          />
          <InfoRow
            label="Expires"
            value={apiKey.expiresAt ? formatTime(apiKey.expiresAt) : 'Never'}
          />
          {apiKey.revokedAt && (
            <InfoRow label="Revoked" value={formatTime(apiKey.revokedAt)} />
          )}
          {apiKey.previousValidUntil && (
            <InfoRow
              label="Old secret works until"
              value={formatTime(apiKey.previousValidUntil)}
            />
          )}
        </InfoList>
      </Section>

      <ActionsSection title="Rotate or revoke" headingId={headingId}>
        <div className="flex flex-col gap-4">
          <KeyActions
            apiKey={apiKey}
            headingId={headingId}
            onSecret={setSecret}
          />
          {secret !== undefined && (
            <SecretOnce label={`The key ${apiKey.prefix}`} secret={secret} />
          )}
        </div>
      </ActionsSection>

      <AuditTrail trail={trail} />
    </div>
  )
}

/** One API key: what it may read, when it was used, and its actions. */
export function ApiKeyDetail({ keyId }: { keyId: string }) {
  const query = useQuery(apiKeyQueryOptions(keyId))
  return (
    <RecordShell
      query={query}
      noun="key"
      back={{ href: '/ops/integrations', label: 'All integrations' }}
    >
      {(apiKey) => <KeyView apiKey={apiKey} />}
    </RecordShell>
  )
}
