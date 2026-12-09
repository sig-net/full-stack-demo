import type {
  Activity,
  ActivityTransaction,
  ActivityType,
} from '@/lib/midnight/ethereum-erc20-vault/activity-v1/activity'
import type { CallerOperationState } from '@/lib/midnight/ethereum-erc20-vault/caller-operation/caller-operation'
import type { VaultRequestState } from '@/lib/midnight/ethereum-erc20-vault/vault-request-v1/vault-request'

/**
 * What the caller must do next for an activity, read from its row alone: start the completion,
 * or nothing while the backend works.
 */
export type ActivityAction = { readonly kind: 'complete' } | { readonly kind: 'none' }

export function activityActionOf(activity: Activity): ActivityAction {
  return activity.resourceState === 'AwaitingCompletion' ? { kind: 'complete' } : { kind: 'none' }
}

/** One step of an activity's flow, in order, with where the activity stands against it. */
export interface ActivityStep {
  readonly label: string
  /** True for a step whose call the page builds, proves and signs with the caller's wallet. */
  readonly signedInPage: boolean
  readonly status: ActivityStepStatus
  /** The identifier the step leaves on a chain or at the MPC, for a step that leaves one. */
  readonly reference: ActivityReference | null
}

export type ActivityStepStatus = 'done' | 'current' | 'pending' | 'failed'

/** An identifier a step leaves behind, with `id` null until the step assigns it, and the block that holds it once a chain recorded it. */
export interface ActivityReference {
  readonly kind: ActivityReferenceKind
  readonly id: string | null
  readonly blockNumber: number | null
}

export type ActivityReferenceKind = 'midnightTransaction' | 'vaultRequest' | 'ethereumTransaction'

/** A step as the list declares it, with the reference's reader when the step leaves one. */
export interface ActivityStepDefinition {
  readonly label: string
  readonly signedInPage: boolean
  readonly reference: {
    readonly kind: ActivityReferenceKind
    readonly idOf: (activity: Activity) => string | null
    readonly blockNumberOf: (activity: Activity) => number | null
  } | null
}

/**
 * Every activity type runs the same ten steps, as every caller operation does: the three
 * steps the MPC and Ethereum take are named for what the type's request does there.
 */
export const ACTIVITY_STEPS_BY_TYPE: Readonly<
  Record<ActivityType, readonly ActivityStepDefinition[]>
> = {
  Deposit: operationSteps(
    'Sweep signed by the MPC',
    'Funds swept on Ethereum',
    'Sweep attested by the MPC',
  ),
  Withdraw: operationSteps(
    'Transfer signed by the MPC',
    'Tokens sent on Ethereum',
    'Transfer attested by the MPC',
  ),
  Swap: operationSteps(
    'Trade signed by the MPC',
    'Tokens traded on Ethereum',
    'Trade attested by the MPC',
  ),
  Supply: operationSteps(
    'Deposit signed by the MPC',
    'Tokens supplied on Ethereum',
    'Deposit attested by the MPC',
  ),
  Redeem: operationSteps(
    'Redeem signed by the MPC',
    'Shares redeemed on Ethereum',
    'Redeem attested by the MPC',
  ),
  Approval: operationSteps(
    'Approval signed by the MPC',
    'Allowance granted on Ethereum',
    'Approval attested by the MPC',
  ),
}

function operationSteps(
  signed: string,
  executed: string,
  attested: string,
): readonly ActivityStepDefinition[] {
  return [
    { label: 'Start call signed by your wallet', signedInPage: true, reference: null },
    {
      label: 'Start call included on Midnight',
      signedInPage: false,
      reference: {
        kind: 'midnightTransaction',
        idOf: (activity) => activity.startTransaction?.hash ?? null,
        blockNumberOf: (activity) => activity.startTransaction?.blockNumber ?? null,
      },
    },
    { label: 'Request flushed to the vault queue', signedInPage: false, reference: null },
    {
      label: 'Request sent to the MPC',
      signedInPage: false,
      reference: {
        kind: 'vaultRequest',
        idOf: (activity) => activity.vaultRequestId,
        blockNumberOf: () => null,
      },
    },
    { label: signed, signedInPage: false, reference: null },
    {
      label: executed,
      signedInPage: false,
      reference: {
        kind: 'ethereumTransaction',
        idOf: (activity) => activity.foreignChainTransaction?.hash ?? null,
        blockNumberOf: (activity) => activity.foreignChainTransaction?.blockNumber ?? null,
      },
    },
    { label: attested, signedInPage: false, reference: null },
    { label: 'Attestation flushed to the vault', signedInPage: false, reference: null },
    { label: 'Completion signed by your wallet', signedInPage: true, reference: null },
    {
      label: 'Completion included on Midnight',
      signedInPage: false,
      reference: {
        kind: 'midnightTransaction',
        idOf: (activity) => activity.completeTransaction?.hash ?? null,
        blockNumberOf: (activity) => activity.completeTransaction?.blockNumber ?? null,
      },
    },
  ]
}

export function activityStepsOf(activity: Activity): ActivityStep[] {
  const { current, failed } = operationProgress(activity)
  const unfulfilled = unfulfilledReasonOf(activity) !== null
  return ACTIVITY_STEPS_BY_TYPE[activity.type].map(({ label, signedInPage, reference }, index) => ({
    label,
    signedInPage,
    status:
      unfulfilled && index === FOREIGN_CHAIN_STEP
        ? 'failed'
        : index < current
          ? 'done'
          : index > current
            ? 'pending'
            : failed
              ? 'failed'
              : 'current',
    reference:
      reference === null
        ? null
        : {
            kind: reference.kind,
            id: reference.idOf(activity),
            blockNumber: reference.blockNumberOf(activity),
          },
  }))
}

/**
 * Why a completed activity did not do what it asked, null for one that did or has not completed:
 * the request's Ethereum leg moved nothing, so the completion only closed it or re-minted what
 * the caller surrendered.
 */
export function unfulfilledReasonOf(activity: Activity): string | null {
  switch (activity.type) {
    case 'Deposit':
      return activity.outcome === 'closed'
        ? 'The sweep on Ethereum failed, so nothing was minted. The tokens are still in your deposit account.'
        : null
    case 'Withdraw':
      return activity.outcome === 'refunded'
        ? 'The transfer on Ethereum failed, so the vault returned your tokens.'
        : null
    case 'Swap':
      return activity.outcome === 'refunded'
        ? 'The trade on Ethereum failed, so the vault returned your tokens.'
        : null
    case 'Supply':
      return activity.outcome === 'refunded'
        ? 'The deposit into the wrapper failed on Ethereum, so the vault returned your tokens.'
        : null
    case 'Redeem':
      return activity.outcome === 'refunded'
        ? 'The redeem on Ethereum failed, so the vault returned your shares.'
        : null
    case 'Approval':
      return activity.outcome === 'closed'
        ? 'The approval on Ethereum failed, so no allowance was granted.'
        : null
    default: {
      const unhandled: never = activity
      throw new Error(`Unhandled activity ${JSON.stringify(unhandled)}`)
    }
  }
}

/** The index of the step the operation stands at, the step count once every step is done. */
function operationProgress(activity: Activity): { current: number; failed: boolean } {
  return PROGRESS_BY_OPERATION_STATE[activity.resourceState](activity)
}

const STEP_COUNT = 10

/** The step whose transaction runs the request on Ethereum. */
const FOREIGN_CHAIN_STEP = 5

const PROGRESS_BY_OPERATION_STATE: Record<
  CallerOperationState,
  (activity: Activity) => { current: number; failed: boolean }
> = {
  AwaitingStartTransaction: (activity) => ({
    current: signingStep(activity.startTransaction, 0),
    failed: false,
  }),
  AwaitingVaultRequest: (activity) => ({
    current:
      activity.vaultRequestState === null ? 2 : VAULT_REQUEST_STEPS[activity.vaultRequestState],
    failed: activity.foreignChainTransaction?.state === 'Failed',
  }),
  AwaitingCompletion: () => ({ current: 8, failed: false }),
  AwaitingCompleteTransaction: (activity) => ({
    current: signingStep(activity.completeTransaction, 8),
    failed: false,
  }),
  Completed: () => ({ current: STEP_COUNT, failed: false }),
  Failed: (activity) => ({
    current: activity.startTransaction?.hash === null ? 0 : 1,
    failed: true,
  }),
}

/** A call stands at its signing step until the page commits it finalised, then at its inclusion step. */
function signingStep(transaction: ActivityTransaction | null, signing: number): number {
  return transaction === null ? signing : signing + 1
}

const VAULT_REQUEST_STEPS: Record<VaultRequestState, number> = {
  AwaitingFlush: 2,
  AwaitingSend: 3,
  AwaitingSignature: 4,
  AwaitingBroadcast: 5,
  AwaitingAttestation: 6,
  AwaitingAttestationQueue: 7,
  AwaitingAttestationFlush: 7,
  Attested: 8,
}
