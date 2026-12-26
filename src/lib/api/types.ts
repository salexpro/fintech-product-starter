import type { components, paths } from './schema.gen'

// Names for the shapes the interface passes around, taken from the
// generated schema so they follow the API.

/** The signed-in user, as GET /api/v1/me returns it. */
export type Me =
  paths['/api/v1/me']['get']['responses'][200]['content']['application/json']

/** How the caller can verify, as GET /api/v1/step-up/methods returns it. */
export type StepUpMethods =
  paths['/api/v1/step-up/methods']['get']['responses'][200]['content']['application/json']

/** The one request a code is for: what its path names, and its body. */
export type ApprovedRequest = components['schemas']['ApprovedRequest']

/** What the server says of a grant it stored, as POST /api/v1/step-up/verify returns it. */
export type StepUpGrant =
  paths['/api/v1/step-up/verify']['post']['responses'][200]['content']['application/json']

/** One of the caller's passkeys. */
export type ApiPasskey = components['schemas']['Passkey']

/** What the caller may do, as GET /api/v1/me/capabilities returns it. */
export type CapabilitiesResponse =
  paths['/api/v1/me/capabilities']['get']['responses'][200]['content']['application/json']
export type ApiCapabilities = components['schemas']['Capabilities']
export type ApiCapability = components['schemas']['Capability']

/** What the caller holds of one asset, with amounts as decimal strings. */
export type ApiBalance = components['schemas']['Balance']
export type ApiAsset = components['schemas']['Asset']

export type UserWithRoles = components['schemas']['UserWithRoles']
export type ApiRole = components['schemas']['Role']
export type ApiPermission = components['schemas']['Permission']
