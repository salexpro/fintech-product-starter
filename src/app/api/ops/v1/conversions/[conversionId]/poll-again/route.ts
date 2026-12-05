import { pollConversionAgainRequest } from '~server/conversions/ops-poll'
import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { pollConversionAgainContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(pollConversionAgainContract)(async ({
  auth,
  body,
  db,
  now,
  params,
  permissions,
  request,
  requestId,
  session,
}) => {
  // A write route always runs in a transaction
  const conversion = await pollConversionAgainRequest(db as Tx, {
    conversionId: params.conversionId,
    expectedVersion: body.expectedVersion,
    note: body.note,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    now,
    requestId,
  })
  // The poll it queued runs as soon as this commits
  kickBackgroundWork()
  return { status: 200, body: conversion }
})
