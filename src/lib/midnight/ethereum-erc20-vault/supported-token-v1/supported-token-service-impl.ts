import 'server-only'

import { bytesToHex, stripHexPrefix } from '@sig-net/midnight'

import type { Caller } from '@/lib/caller/caller'
import { messageOf } from '@/lib/message-of'
import type { MidnightEthereumErc20VaultConfig } from '@/lib/config/midnight-ethereum-erc20-vault-config'
import type { MidnightSignetConfig } from '@/lib/config/midnight-signet-config'
import { depositAccountOf } from '@/lib/midnight/ethereum-erc20-vault/deposit-account'
import type { Erc20Metadata, Erc20Reader } from '@/lib/midnight/ethereum-erc20-vault/erc20-reader'
import type { DepositAccountFund } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/deposit-account-fund'
import type { SupportedToken } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import {
  type AllowTokenArgs,
  AllowTokenRefusal,
  type ListDepositAccountFundsArgs,
  type ListSupportedTokensArgs,
  type PrepareAllowTokenArgs,
  type SupportedTokenService,
} from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service'
import type { AllowedTokenLedger } from '@/lib/midnight/ethereum-erc20-vault/vault-ledger'
import type {
  MidnightLedgerTransactionStatus,
  MidnightTransactionLedger,
} from '@/lib/midnight/transaction-v1/transaction-ledger'

export class SupportedTokenServiceImpl implements SupportedTokenService {
  private readonly vaultLedger: AllowedTokenLedger
  private readonly transactionLedger: MidnightTransactionLedger
  private readonly erc20Reader: Erc20Reader
  private readonly signet: MidnightSignetConfig
  private readonly vault: MidnightEthereumErc20VaultConfig
  private readonly inclusionWait: InclusionWait

  constructor(
    vaultLedger: AllowedTokenLedger,
    transactionLedger: MidnightTransactionLedger,
    erc20Reader: Erc20Reader,
    signet: MidnightSignetConfig,
    vault: MidnightEthereumErc20VaultConfig,
    inclusionWait: InclusionWait = INCLUSION_WAIT,
  ) {
    this.vaultLedger = vaultLedger
    this.transactionLedger = transactionLedger
    this.erc20Reader = erc20Reader
    this.signet = signet
    this.vault = vault
    this.inclusionWait = inclusionWait
  }

  async listSupportedTokens(_args: ListSupportedTokensArgs): Promise<SupportedToken[]> {
    const allowed = await this.allowedTokens()
    return Promise.all(
      allowed.map(async ({ erc20Address, fees }) => ({
        erc20Address,
        ...(await this.erc20Reader.metadata(erc20Address)),
        fees,
      })),
    )
  }

  async listDepositAccountFunds(
    _caller: Caller,
    { userCommitment }: ListDepositAccountFundsArgs,
  ): Promise<DepositAccountFund[]> {
    const account = depositAccountOf(userCommitment, this.signet, this.vault)
    const allowed = await this.allowedTokens()
    const balances = await Promise.all(
      allowed.map(async ({ erc20Address }) => ({
        erc20Address,
        amount: await this.erc20Reader.balanceOf(erc20Address, account),
      })),
    )
    return balances.filter((fund) => fund.amount > 0n)
  }

  async prepareAllowToken(
    _caller: Caller,
    { erc20Address }: PrepareAllowTokenArgs,
  ): Promise<Erc20Metadata> {
    const allowed = await this.allowedTokens()
    if (allowed.some((token) => token.erc20Address === erc20Address)) {
      throw new AllowTokenRefusal(`the vault already allows ${erc20Address}`)
    }
    try {
      return await this.erc20Reader.metadata(erc20Address)
    } catch (error: unknown) {
      throw new AllowTokenRefusal(`${erc20Address} answers no ERC20 metadata`, {
        cause: error,
      })
    }
  }

  async allowToken(
    _caller: Caller,
    { erc20Address, finalizedTx }: AllowTokenArgs,
  ): Promise<SupportedToken> {
    let txId: string
    try {
      txId = await this.transactionLedger.submit(finalizedTx)
    } catch (error: unknown) {
      throw new AllowTokenRefusal(`the node refused the call: ${messageOf(error)}`, {
        cause: error,
      })
    }
    const status = await this.verdictOf(txId)
    if (status.outcome === 'failed') {
      throw new AllowTokenRefusal(`the ledger failed ${txId}: ${status.error}`)
    }
    const token = (await this.listSupportedTokens({})).find(
      (supported) => supported.erc20Address === erc20Address,
    )
    if (token === undefined) {
      throw new AllowTokenRefusal(`${txId} succeeded without allowing ${erc20Address}`)
    }
    return token
  }

  /** Reads the ledger every `intervalMs` until it records a verdict, refusing once `timeoutMs` has passed. */
  private async verdictOf(
    txId: string,
  ): Promise<Exclude<MidnightLedgerTransactionStatus, { outcome: 'pending' }>> {
    const { intervalMs, timeoutMs } = this.inclusionWait
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const status = await this.transactionLedger.status(txId)
      if (status.outcome !== 'pending') return status
      if (Date.now() >= deadline) {
        throw new AllowTokenRefusal(
          `${txId} has no verdict after ${timeoutMs / 1000} s: reload the page to see whether it landed`,
        )
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
  }

  /** The allowlist with lower-case `0x` addresses, the form every address in the application takes. */
  private async allowedTokens(): Promise<Pick<SupportedToken, 'erc20Address' | 'fees'>[]> {
    const { allowedTokens } = await this.vaultLedger.state()
    return Array.from(allowedTokens, ([bytes, { fees }]) => ({
      erc20Address: `0x${stripHexPrefix(bytesToHex(bytes))}`.toLowerCase(),
      fees,
    }))
  }
}

/** How often and how long `allowToken` reads the ledger for the call's verdict. */
export interface InclusionWait {
  readonly intervalMs: number
  readonly timeoutMs: number
}

const INCLUSION_WAIT: InclusionWait = { intervalMs: 2_000, timeoutMs: 120_000 }
