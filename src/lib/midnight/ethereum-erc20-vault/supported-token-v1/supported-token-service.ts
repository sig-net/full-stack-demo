import { z } from 'zod'

import type { Caller } from '@/lib/caller/caller'
import type { DepositAccountFund } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/deposit-account-fund'
import type { SupportedToken } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import { userCommitmentSchema } from '@/lib/midnight/ethereum-erc20-vault/vault-secret'
import type { Erc20Metadata } from '@/lib/midnight/ethereum-erc20-vault/erc20-reader'
import { evmAddressSchema, hexBytesSchema } from '@/lib/value-schemas'

/**
 * What the vault admits, what a caller holds of it on Ethereum, and the deployer's additions to
 * the allowlist. The allowlist is public vault state, so its read takes no caller.
 */
export interface SupportedTokenService {
  /** The vault's allowlist in ledger order, each token with the metadata its contract reports and its fees. */
  listSupportedTokens(args: ListSupportedTokensArgs): Promise<SupportedToken[]>
  /** The supported tokens the caller's deposit account holds above zero, in allowlist order. */
  listDepositAccountFunds(
    caller: Caller,
    args: ListDepositAccountFundsArgs,
  ): Promise<DepositAccountFund[]>
  /** The metadata the token's contract reports, refused with `AllowTokenRefusal` when the vault already allows it or its contract answers no metadata. */
  prepareAllowToken(caller: Caller, args: PrepareAllowTokenArgs): Promise<Erc20Metadata>
  /**
   * Submits the deployer's finalised `addAllowedToken` call and waits for the ledger's verdict,
   * refused with `AllowTokenRefusal` when the node or the ledger refuses it, or when no verdict
   * arrives in time.
   */
  allowToken(caller: Caller, args: AllowTokenArgs): Promise<SupportedToken>
}

/** A refusal the page shows the deployer as it stands. */
export class AllowTokenRefusal extends Error {
  readonly name = 'AllowTokenRefusal'
}

export const listSupportedTokensArgsSchema = z.object({})
export type ListSupportedTokensArgs = z.infer<typeof listSupportedTokensArgsSchema>

/** The commitment of the vault secret picks the deposit account whose funds are read. */
export const listDepositAccountFundsArgsSchema = z.object({ userCommitment: userCommitmentSchema })
export type ListDepositAccountFundsArgs = z.infer<typeof listDepositAccountFundsArgsSchema>

export const prepareAllowTokenArgsSchema = z.object({
  erc20Address: evmAddressSchema,
})
export type PrepareAllowTokenArgs = z.infer<typeof prepareAllowTokenArgsSchema>

/** The finalised bytes are hex in the ledger's serialisation, which the server submits without inspecting. */
export const allowTokenArgsSchema = prepareAllowTokenArgsSchema.extend({
  finalizedTx: hexBytesSchema,
})
export type AllowTokenArgs = z.infer<typeof allowTokenArgsSchema>
