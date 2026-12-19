# 0015: Outbound webhooks from the outbox

Status: accepted

## Context

The business's other systems want to know when a transfer ends without
asking every few minutes. Telling them is easy to get wrong in ways
that matter for money:

- A webhook sent for a move that then rolled back tells a system about
  money that never moved. One lost when the process stops tells it
  nothing.
- An endpoint that is slow or down must not hold up a deposit or a
  payout.
- The URL is typed by a person, and the app calls it from inside its
  own network, next to the database and the platform's metadata
  service.
- A receiver must be able to tell a genuine webhook from a forged or
  replayed one, ideally with a library it already has.
- What a webhook carries goes to a place the app does not control.

## Decision

- **Told in the transaction of the move.** When a transfer moves to a
  state its customer sees as an end (completed, failed or returned),
  `moveTransfer` appends an outbox event in the same transaction
  ([ADR 0006](0006-postgres-outbox.md)). Its id is derived from the
  transfer and the type, so each transfer makes each type once. It is
  asked of the state the customer sees, so a hold or a parked transfer
  makes no event, and a rejected withdrawal is a failure like any
  other.
- **One event, numbered under a lock.** Its handler writes the event
  and one delivery for each active endpoint that asked for the type. A
  short lock, held by this handler only, makes the order of the
  numbers the order of the commits, so the partner API's events list
  can be paged with a cursor and never skips an event that committed
  late.
- **Each try is an outbox event, in a lane of its own.** The tries run
  in the outbox's `deliveries` lane, which the webhook sweeper drains
  after the money's own work, with what is left of the run. No transfer
  waits for a webhook to commit, and a webhook never undoes one. The
  call is made inside the try's transaction, though, so a slow endpoint
  can still delay other work (see the consequences). The emergency
  stop and the pause of `integrations.deliver` stop them like any
  other work.
- **Retries with a growing wait.** Eight tries over about a day and a
  third, with up to a tenth added at random, then `failed` until a
  person presses Send again, which starts a new round with the same
  `webhook-id` ([integrations.md](../integrations.md#retries)). Each
  try records its outcome as a short reason, the status code and the
  time taken, never the answer's body: a URL could lead to a page a
  person should not read through the console. A try that throws, a bug
  or the database, is run again by the outbox, and its last attempt
  counts it as a failed try (`app_error`) instead of dying, so a
  delivery goes on by its own schedule.
- **Signed by the Standard Webhooks spec.** HMAC-SHA256 over the id,
  the timestamp and the body, in the `webhook-id`, `webhook-timestamp`
  and `webhook-signature` headers. The test signs the vector the spec's
  own libraries test against. During a rotation every webhook carries
  a signature for each secret, so the receiver can move over at its
  own pace.
- **The signing secret is encrypted, not hashed**, since signing needs
  it whole: AES-256-GCM, with a key derived from `AUTH_SECRET` under a
  label of its own, and the endpoint's id bound in, so a sealed secret
  copied to another row does not open.
- **One function makes the call**, and it refuses the inside of the
  network: https only, the name resolved once and every address
  checked to be public, the connection made to that address, no
  redirects, one deadline of five seconds, and at most 16 KB read and
  thrown away. The address is checked on every try, not when the URL is
  saved.
- **A thin body.** Ids, the type, the state the customer sees, the
  amount as a decimal string, the asset and the time. The rest is read
  from the partner API with a key ([ADR 0014](0014-api-keys.md)).
- **At most ten active endpoints**, which bounds what one event sets
  off.
- **In demo mode no webhook leaves the app.** Each try goes to a sink
  inside it, which checks the signature and keeps what it received
  ([demo mode](../demo.md#webhooks-go-to-a-sink-inside-the-app)).

## Alternatives

- **A message broker or a hosted webhook service.** One more system to
  run, pay for and secure. The outbox already gives the transaction,
  retries and a console for what is stuck.
- **Sending from the request that moved the money.** A slow endpoint
  would hold the request up, and a call that went out before a
  rollback could not be taken back.
- **A signing scheme of our own.** Every receiver would have to write
  its own check. With the spec, many have a library already, and the
  check in [integrations.md](../integrations.md#checking-a-signature-in-node)
  is a few lines.
- **A full record in the body.** A webhook sent to the wrong place, or
  logged by a proxy, would carry more. The partner API holds the record
  behind a key that can be revoked.
- **Delivering in order for each endpoint.** One event that fails
  would hold back every later one for up to a day. Receivers get the
  timestamp and the ordered events list instead.
- **Checking the URL only when it is saved.** A name can point
  somewhere else tomorrow, and a name that answers with a public
  address once and a private one the next time would get through.

## Consequences

- **At least once, not exactly once.** The call happens before the
  try's transaction commits. If the worker stops in between, the outbox
  runs the try again and the receiver gets the same webhook twice, with
  the same `webhook-id`. Send again repeats one on purpose: it asks for
  no fresh code, works on a delivered webhook too, and can be pressed
  again once each round ends, always with the same `webhook-id`.
  Receivers must skip an id they have seen, or they may book a transfer
  twice.
- **No order.** A `transfer.returned` can arrive before the
  `transfer.settled` of the same transfer.
- **A paused endpoint misses events.** No delivery is made for it while
  it is paused, and its system reads what it missed from the events
  list.
- **A new `AUTH_SECRET` leaves the signing secrets unreadable.** Tries
  then fail without sending, until each endpoint gets a new secret
  ([rotating a secret](../runbooks/secret-rotation.md#auth_secret)).
  That rotation keeps no overlap, whichever was chosen, since the old
  secret no longer opens. An old secret that does not open is never
  signed with: the webhook goes out with the new one alone.
- **An endpoint that always fails is not paused by the app.** Each of
  its deliveries is tried eight times, and the runbook says what a
  person does ([runbook](../runbooks/stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing)).
- **The guard has limits.** Any port is allowed, and a public address
  that forwards to a private one cannot be told apart. Every IPv6
  global unicast address passes, so in a deployment whose own network
  uses such addresses the hosts beside the app can be reached. The
  outcome of a try says whether a name resolves from inside, though
  nothing is sent to it, and staff who read the area see it. A
  deployment that needs more sends webhooks through an egress proxy
  with its own allow list ([threat model](../security.md#known-gaps)).
- **The URL is shown whole to admins only.** The audit log keeps the
  host, since a path or a query can hold a token, and an auditor sees
  the URL with `/…` in place of both.
- **A slow endpoint can delay other work, by up to its deadline.** A
  try makes its call inside the transaction of its outbox event, which
  holds a database connection, the event's row lock and the delivery's
  for up to the five seconds of the deadline. One kick of background
  work runs at a time in a process, so the next one, the money's work
  with it, waits that long. The lane is first in, first out, so an
  endpoint that hangs makes the webhooks of the others behind it wait,
  and spends five seconds of its run on each try. A person pauses a
  hanging endpoint early ([runbook](../runbooks/stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing)).
- **A try waits for a run of background work.** On a quiet deployment
  that is the tick, every 15 minutes, so the first waits are longer
  than the table says.
