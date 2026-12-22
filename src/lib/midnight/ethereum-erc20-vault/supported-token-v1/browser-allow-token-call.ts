import type { LoginCredential } from '@/lib/caller/login-credential'
import type { ClientConfig } from '@/lib/config/client-config'
import { browserVaultCallProviders } from '@/lib/midnight/ethereum-erc20-vault/browser-vault-call-providers'
import {
  type CallerCallArgs,
  runCallerCall,
} from '@/lib/midnight/ethereum-erc20-vault/caller-operation/run-caller-call'
import { AllowTokenCallBuilder } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/allow-token-call-builder'
import type {
  SupportedToken,
  VaultTokenFees,
} from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import type {
  AllowTokenArgs,
  PrepareAllowTokenArgs,
} from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service'
import type {
  AllowTokenInputsResult,
  SupportedTokenResult,
} from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service-adaptor'

/** Adds a token to the vault's allowlist from the page, whose deployer gate refuses any other caller while the call is built. */
export async function allowTokenInBrowser(args: AllowTokenInBrowserArgs): Promise<SupportedToken> {
  const { actions, builder, wallet, login, vaultSecret, erc20Address, fees, onStage } = args
  const allowed = await runCallerCall({
    operation: 'token allowance',
    wallet,
    login,
    vaultSecret,
    onStage,
    prepare: async () => actions.prepareAllowToken(await login.credential(), { erc20Address }),
    circuitArgs: (_metadata, caller) => ({ ...caller, erc20Address, fees }),
    build: (circuitArgs) => builder.build(circuitArgs),
    record: async (_metadata, finalizedTx) =>
      actions.allowToken(await login.credential(), {
        erc20Address,
        finalizedTx,
      }),
  })
  return allowed.token
}

/** The builder over the page's providers, fetching the vault's prover keys from `origin`. */
export function browserAllowTokenCallBuilder(
  config: ClientConfig,
  origin: string,
): AllowTokenCallBuilder {
  const { providers, proofProvider } = browserVaultCallProviders(config, origin)
  return new AllowTokenCallBuilder(providers, () => Promise.resolve(proofProvider))
}

/** The allow-token server actions, as the page imports them. */
export interface AllowTokenActions {
  prepareAllowToken(
    credential: LoginCredential,
    args: PrepareAllowTokenArgs,
  ): Promise<AllowTokenInputsResult>
  allowToken(credential: LoginCredential, args: AllowTokenArgs): Promise<SupportedTokenResult>
}

export interface AllowTokenInBrowserArgs extends CallerCallArgs<AllowTokenCallBuilder> {
  readonly actions: AllowTokenActions
  /** `0x` plus 40 hex characters. */
  readonly erc20Address: string
  readonly fees: VaultTokenFees
}
