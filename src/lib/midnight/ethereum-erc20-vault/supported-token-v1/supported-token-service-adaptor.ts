import 'server-only'

import { z } from 'zod'

import { resolveCaller } from '@/lib/caller/resolve-caller'
import type { MidnightNetworkId } from '@/lib/config/midnight-network-config'
import type { Erc20Metadata } from '@/lib/midnight/ethereum-erc20-vault/erc20-reader'
import type { DepositAccountFund } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/deposit-account-fund'
import type { SupportedToken } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import {
  allowTokenArgsSchema,
  AllowTokenRefusal,
  listDepositAccountFundsArgsSchema,
  listSupportedTokensArgsSchema,
  prepareAllowTokenArgsSchema,
  type SupportedTokenService,
} from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service'
import type { Logger } from '@/lib/logging/logger'

/** Adapts the supported token service to the wire: untrusted arguments are parsed, every method but the allowlist read takes the login credential, and an allow-token refusal is a result. */
export class SupportedTokenServiceAdaptor {
  private readonly supportedTokenService: SupportedTokenService
  private readonly networkId: MidnightNetworkId
  private readonly logger: Logger

  constructor(
    supportedTokenService: SupportedTokenService,
    networkId: MidnightNetworkId,
    logger: Logger,
  ) {
    this.supportedTokenService = supportedTokenService
    this.networkId = networkId
    this.logger = logger
  }

  async listSupportedTokens(args: unknown): Promise<SupportedTokenListResult> {
    this.logger.debug('method called', { method: 'listSupportedTokens' })
    const parsed = listSupportedTokensArgsSchema.safeParse(args)
    if (!parsed.success) {
      return { ok: false, error: z.prettifyError(parsed.error) }
    }
    return { ok: true, tokens: await this.supportedTokenService.listSupportedTokens(parsed.data) }
  }

  async listDepositAccountFunds(
    credential: unknown,
    args: unknown,
  ): Promise<DepositAccountFundListResult> {
    const caller = resolveCaller(credential, this.networkId)
    this.logger.debug('method called', { method: 'listDepositAccountFunds', caller: caller.name })
    const parsed = listDepositAccountFundsArgsSchema.safeParse(args)
    if (!parsed.success) {
      return { ok: false, error: z.prettifyError(parsed.error) }
    }
    return {
      ok: true,
      funds: await this.supportedTokenService.listDepositAccountFunds(caller, parsed.data),
    }
  }

  async prepareAllowToken(credential: unknown, args: unknown): Promise<AllowTokenInputsResult> {
    const caller = resolveCaller(credential, this.networkId)
    this.logger.debug('method called', {
      method: 'prepareAllowToken',
      caller: caller.name,
    })
    const parsed = prepareAllowTokenArgsSchema.safeParse(args)
    if (!parsed.success) {
      return { ok: false, error: z.prettifyError(parsed.error) }
    }
    return outcomeOf<AllowTokenInputsResult>(async () => ({
      ok: true,
      inputs: await this.supportedTokenService.prepareAllowToken(caller, parsed.data),
    }))
  }

  async allowToken(credential: unknown, args: unknown): Promise<SupportedTokenResult> {
    const caller = resolveCaller(credential, this.networkId)
    this.logger.debug('method called', {
      method: 'allowToken',
      caller: caller.name,
    })
    const parsed = allowTokenArgsSchema.safeParse(args)
    if (!parsed.success) {
      return { ok: false, error: z.prettifyError(parsed.error) }
    }
    return outcomeOf<SupportedTokenResult>(async () => ({
      ok: true,
      token: await this.supportedTokenService.allowToken(caller, parsed.data),
    }))
  }
}

export type SupportedTokenListResult =
  | { readonly ok: true; readonly tokens: SupportedToken[] }
  | { readonly ok: false; readonly error: string }

export type DepositAccountFundListResult =
  | { readonly ok: true; readonly funds: DepositAccountFund[] }
  | { readonly ok: false; readonly error: string }

/** The token's metadata as the `inputs` the page's call runner expects from a prepare. */
export type AllowTokenInputsResult =
  | { readonly ok: true; readonly inputs: Erc20Metadata }
  | { readonly ok: false; readonly error: string }

export type SupportedTokenResult =
  | { readonly ok: true; readonly token: SupportedToken }
  | { readonly ok: false; readonly error: string }

async function outcomeOf<Result>(
  action: () => Promise<Result>,
): Promise<Result | { readonly ok: false; readonly error: string }> {
  try {
    return await action()
  } catch (error: unknown) {
    if (error instanceof AllowTokenRefusal) {
      return { ok: false, error: error.message }
    }
    throw error
  }
}
