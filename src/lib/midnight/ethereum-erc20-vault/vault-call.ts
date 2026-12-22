/**
 * The vault's circuit calls as unproven transactions, built by midnight-js under a one-call
 * private state, in any runtime that reaches the indexer and holds the prover material.
 */

import type { Contract as CompactContract } from '@midnight-ntwrk/compact-js/effect'
import type { ContractModuleProvider } from '@midnight-ntwrk/compact-runtime'
import {
  type CallTxOptions,
  createCallTxOptions,
  createUnprovenCallTx,
} from '@midnight-ntwrk/midnight-js/contracts'
import {
  createLedger9WalletProvider,
  type MidnightConfig,
  type PublicDataProvider,
  type WalletProvider,
  type ZKConfigProvider,
} from '@midnight-ntwrk/midnight-js/types'
import { bytesToHex, hexToBytes } from '@sig-net/midnight'
import {
  type Contract,
  createVaultPrivateState,
  evmAddressBytes,
  feeRecipientEncryptionMapping,
  type TokenFees,
  VAULT_PRIVATE_STATE_ID,
  type VaultCircuitId,
  type VaultCompiledContract,
  type VaultLedgerState,
  type VaultPrivateState,
  vaultTokenFees,
} from '@sig-net/midnight-examples-erc20-vault-contract'

import { vaultTokenType } from '@/lib/midnight/ethereum-erc20-vault/vault-token-infos'
import { MemoryPrivateStateProvider } from '@/lib/midnight/memory-private-state-provider'
import type { WalletPublicKeys } from '@/lib/midnight/wallet/wallet'

/** One private state provider per call: the secret lives only as long as the call it proves. */
export async function buildVaultCall<Circuit extends VaultCircuitId>(
  providers: VaultCallProviders,
  privateState: VaultPrivateState,
  wallet: WalletPublicKeys,
  options: CallTxOptions<VaultContract, Circuit>,
): Promise<string> {
  const privateStateProvider = await MemoryPrivateStateProvider.holding(
    providers.vaultAddress,
    VAULT_PRIVATE_STATE_ID,
    privateState,
  )
  const call = await createUnprovenCallTx(
    {
      publicDataProvider: providers.publicDataProvider,
      zkConfigProvider: providers.zkConfigProvider,
      walletProvider: walletProviderOf(wallet),
      privateStateProvider,
      config: providers.config,
      contractModuleProvider: VAULT_CONTRACT_MODULE_PROVIDER,
    },
    { ...options, privateStateId: VAULT_PRIVATE_STATE_ID },
  )
  return bytesToHex(call.private.unprovenTx.serialize())
}

/** What every call reads beside its private state: the contract's public state through the indexer, the prover material, the contract it calls, and the network and lifetime it is built for. */
export interface VaultCallProviders {
  readonly publicDataProvider: PublicDataProvider
  readonly zkConfigProvider: ZKConfigProvider<VaultCircuitId>
  readonly compiledContract: VaultCompiledContract
  readonly vaultAddress: string
  readonly config: MidnightConfig
}

/** The intent lifetime of every vault call, which balancing and proving must finish inside. */
export const VAULT_CALL_TTL_SECONDS = 60 * 60

/** Every callee resolves to the signet signer module the vault package bundles, and the runtime refuses a callee whose deployed verifier keys differ from it. */
const VAULT_CONTRACT_MODULE_PROVIDER: ContractModuleProvider = {
  resolve: () => () =>
    import('@sig-net/midnight-examples-erc20-vault-contract/managed/SignetSigner/contract/index.js'),
}

export type VaultContract = Contract<VaultPrivateState>

/** A vault circuit proves in minutes on a loaded host, well past the SDK's five-minute default. */
export const PROOF_TIMEOUT_MS = 15 * 60 * 1000

/** `encryptionKeys` names the wallets, beyond the caller's own, that receive a coin the call mints. */
export function vaultCallOptions<Circuit extends VaultCircuitId>(
  providers: VaultCallProviders,
  circuit: Circuit,
  args: CompactContract.Contract.CircuitParameters<VaultContract, Circuit>,
  encryptionKeys?: FeeRecipientEncryptionKeys,
): CallTxOptions<VaultContract, Circuit> {
  return createCallTxOptions(
    providers.compiledContract,
    circuit,
    providers.vaultAddress,
    VAULT_PRIVATE_STATE_ID,
    encryptionKeys,
    args,
  )
}

/** What a fee-charging start takes from the ledger it is built against: the fee on top of the principal, and the keys the fee coin is encrypted to. */
export interface StartFee {
  readonly amount: bigint
  readonly recipientEncryptionKeys: FeeRecipientEncryptionKeys
}

export type FeeRecipientEncryptionKeys = ReturnType<typeof feeRecipientEncryptionMapping>

/** The fee for `action` on the vault coin of `erc20Address`, which the start circuit reads from the same ledger. */
export function startFeeOf(
  state: VaultLedgerState,
  erc20Address: Uint8Array,
  action: keyof TokenFees,
): StartFee {
  return {
    amount: vaultTokenFees(state, erc20Address)[action],
    recipientEncryptionKeys: feeRecipientEncryptionMapping(state),
  }
}

/** The call builder reads the wallet's keys, and the wallet itself balances later, elsewhere. */
function walletProviderOf(wallet: WalletPublicKeys): WalletProvider {
  return createLedger9WalletProvider({
    getCoinPublicKey: () => wallet.coinPublicKey,
    getEncryptionPublicKey: () => wallet.encryptionPublicKey,
    balanceTx: () =>
      Promise.reject(new Error('Balancing belongs to the signer wallet, not the call builder')),
  })
}

/** The private state of a permissionless call: those circuits never read the secret witness, so a random one proves. */
export function permissionlessVaultPrivateState(): VaultPrivateState {
  return createVaultPrivateState(crypto.getRandomValues(new Uint8Array(32)))
}

export function startDepositCallOptions(
  providers: VaultCallProviders,
  args: StartDepositCircuitArgs,
): CallTxOptions<VaultContract, 'startDeposit'> {
  return vaultCallOptions(providers, 'startDeposit', [
    args.inIndex,
    args.evmNonce,
    {
      gasLimit: args.gas.gasLimit,
      maxFeePerGas: args.gas.maxFeePerGas,
      maxPriorityFeePerGas: args.gas.maxPriorityFeePerGas,
    },
    { erc20Address: evmAddressBytes(args.erc20Address), amount: args.amount },
  ])
}

/** The caller's secret as the witness and the wallet's keys, which every caller circuit takes. */
export interface CallerCircuitArgs {
  readonly secretKey: Uint8Array
  readonly wallet: WalletPublicKeys
}

/** The EIP-1559 fee envelope of the request's EVM transaction, fixed at start. */
export interface GasEnvelope {
  readonly gasLimit: bigint
  readonly maxFeePerGas: bigint
  readonly maxPriorityFeePerGas: bigint
}

export interface StartDepositCircuitArgs extends CallerCircuitArgs {
  readonly inIndex: bigint
  readonly evmNonce: bigint
  readonly gas: GasEnvelope
  /** `0x` plus 40 hex characters. */
  readonly erc20Address: string
  readonly amount: bigint
}

export function completeDepositCallOptions(
  providers: VaultCallProviders,
  args: CompleteDepositCircuitArgs,
): CallTxOptions<VaultContract, 'completeDeposit'> {
  return vaultCallOptions(providers, 'completeDeposit', [
    args.requestId,
    args.serializedOutput,
    args.mintNonce,
    NO_RECIPIENT,
  ])
}

export interface CompleteDepositCircuitArgs extends CallerCircuitArgs {
  readonly requestId: Uint8Array
  /** One byte: the attested transfer result for an executed sweep, ignored for the other verdicts. */
  readonly serializedOutput: Uint8Array
  /** 32 random bytes, fresh per call. */
  readonly mintNonce: Uint8Array
}

/** The surrendered coin is a fresh coin of the sent token's vault coin type worth exactly `amount` plus the fee, which the caller's wallet funds when it balances the call. */
export function startWithdrawCallOptions(
  providers: VaultCallProviders,
  args: StartWithdrawCircuitArgs,
  fee: StartFee,
): CallTxOptions<VaultContract, 'startWithdraw'> {
  return vaultCallOptions(
    providers,
    'startWithdraw',
    [
      args.inIndex,
      {
        erc20Address: evmAddressBytes(args.erc20Address),
        amount: args.amount,
        destEvmAddress: evmAddressBytes(args.destEvmAddress),
      },
      {
        nonce: crypto.getRandomValues(new Uint8Array(32)),
        color: hexToBytes(vaultTokenType(args.erc20Address, providers.vaultAddress)),
        value: args.amount + fee.amount,
      },
    ],
    fee.recipientEncryptionKeys,
  )
}

export interface StartWithdrawCircuitArgs extends CallerCircuitArgs {
  readonly inIndex: bigint
  /** `0x` plus 40 hex characters, both of them. */
  readonly erc20Address: string
  readonly destEvmAddress: string
  readonly amount: bigint
}

export function completeWithdrawCallOptions(
  providers: VaultCallProviders,
  args: CompleteWithdrawCircuitArgs,
): CallTxOptions<VaultContract, 'completeWithdraw'> {
  return vaultCallOptions(providers, 'completeWithdraw', [
    args.requestId,
    args.serializedOutput,
    args.mintNonce,
  ])
}

export interface CompleteWithdrawCircuitArgs extends CallerCircuitArgs {
  readonly requestId: Uint8Array
  /** One byte: the attested transfer result for an executed withdrawal, ignored for the other verdicts. */
  readonly serializedOutput: Uint8Array
  /** 32 random bytes, fresh per call. */
  readonly mintNonce: Uint8Array
}

/** The surrendered coin is a fresh coin of the stata underlying's vault coin type worth exactly `amount` plus the fee, which the caller's wallet funds when it balances the call. */
export function startSupplyCallOptions(
  providers: VaultCallProviders,
  args: StartSupplyCircuitArgs,
  fee: StartFee,
): CallTxOptions<VaultContract, 'startSupply'> {
  return vaultCallOptions(
    providers,
    'startSupply',
    [
      args.inIndex,
      { amount: args.amount },
      {
        nonce: crypto.getRandomValues(new Uint8Array(32)),
        color: hexToBytes(vaultTokenType(args.underlyingErc20Address, providers.vaultAddress)),
        value: args.amount + fee.amount,
      },
    ],
    fee.recipientEncryptionKeys,
  )
}

export interface StartSupplyCircuitArgs extends CallerCircuitArgs {
  readonly inIndex: bigint
  readonly amount: bigint
  /** The underlying the vault pins, `0x` plus 40 hex characters: the surrendered coin is its vault coin. */
  readonly underlyingErc20Address: string
}

export function completeSupplyCallOptions(
  providers: VaultCallProviders,
  args: CompleteSupplyCircuitArgs,
): CallTxOptions<VaultContract, 'completeSupply'> {
  return vaultCallOptions(providers, 'completeSupply', [
    args.requestId,
    args.serializedOutput,
    args.mintNonce,
  ])
}

export interface CompleteSupplyCircuitArgs extends CallerCircuitArgs {
  readonly requestId: Uint8Array
  /** 32 bytes: the attested shares for an executed deposit, ignored for the other verdicts. */
  readonly serializedOutput: Uint8Array
  /** 32 random bytes, fresh per call. */
  readonly mintNonce: Uint8Array
}

/** The surrendered coin is a fresh coin of the wrapper's vault coin type worth exactly `shares` plus the fee, which the caller's wallet funds when it balances the call. */
export function startRedeemCallOptions(
  providers: VaultCallProviders,
  args: StartRedeemCircuitArgs,
  fee: StartFee,
): CallTxOptions<VaultContract, 'startRedeem'> {
  return vaultCallOptions(
    providers,
    'startRedeem',
    [
      args.inIndex,
      { shares: args.shares },
      {
        nonce: crypto.getRandomValues(new Uint8Array(32)),
        color: hexToBytes(vaultTokenType(args.stataErc20Address, providers.vaultAddress)),
        value: args.shares + fee.amount,
      },
    ],
    fee.recipientEncryptionKeys,
  )
}

export interface StartRedeemCircuitArgs extends CallerCircuitArgs {
  readonly inIndex: bigint
  /** The wrapper the vault pins, `0x` plus 40 hex characters: its vault coin is the one surrendered. */
  readonly stataErc20Address: string
  readonly shares: bigint
}

export function completeRedeemCallOptions(
  providers: VaultCallProviders,
  args: CompleteRedeemCircuitArgs,
): CallTxOptions<VaultContract, 'completeRedeem'> {
  return vaultCallOptions(providers, 'completeRedeem', [
    args.requestId,
    args.serializedOutput,
    args.mintNonce,
  ])
}

export interface CompleteRedeemCircuitArgs extends CallerCircuitArgs {
  readonly requestId: Uint8Array
  /** 32 bytes: the attested assets paid out for an executed redeem, ignored for the other verdicts. */
  readonly serializedOutput: Uint8Array
  /** 32 random bytes, fresh per call. */
  readonly mintNonce: Uint8Array
}

/** The surrendered coin is a fresh coin of the sold token's vault coin type worth exactly `amountInMaximum` plus the fee, which the caller's wallet funds when it balances the call. */
export function startSwapCallOptions(
  providers: VaultCallProviders,
  args: StartSwapCircuitArgs,
  fee: StartFee,
): CallTxOptions<VaultContract, 'startSwap'> {
  return vaultCallOptions(
    providers,
    'startSwap',
    [
      args.inIndex,
      {
        erc20AddressIn: evmAddressBytes(args.erc20AddressIn),
        erc20AddressOut: evmAddressBytes(args.erc20AddressOut),
        fee: args.fee,
        amountOut: args.amountOut,
        amountInMaximum: args.amountInMaximum,
      },
      {
        nonce: crypto.getRandomValues(new Uint8Array(32)),
        color: hexToBytes(vaultTokenType(args.erc20AddressIn, providers.vaultAddress)),
        value: args.amountInMaximum + fee.amount,
      },
    ],
    fee.recipientEncryptionKeys,
  )
}

export interface StartSwapCircuitArgs extends CallerCircuitArgs {
  readonly inIndex: bigint
  /** `0x` plus 40 hex characters, both of them: the sold token's vault coin is the one surrendered. */
  readonly erc20AddressIn: string
  readonly erc20AddressOut: string
  /** The Uniswap V3 pool fee tier, such as 500 or 3000. */
  readonly fee: bigint
  readonly amountOut: bigint
  readonly amountInMaximum: bigint
}

export function completeSwapCallOptions(
  providers: VaultCallProviders,
  args: CompleteSwapCircuitArgs,
): CallTxOptions<VaultContract, 'completeSwap'> {
  return vaultCallOptions(providers, 'completeSwap', [
    args.requestId,
    args.serializedOutput,
    args.mintNonce,
    args.changeNonce,
  ])
}

export interface CompleteSwapCircuitArgs extends CallerCircuitArgs {
  readonly requestId: Uint8Array
  /** 32 bytes: the attested `amountIn` for an executed swap, ignored for the other verdicts. */
  readonly serializedOutput: Uint8Array
  /** 32 random bytes each, fresh per call and different from each other. */
  readonly mintNonce: Uint8Array
  readonly changeNonce: Uint8Array
}

/** Deployer-gated: the contract refuses any other caller's secret at build time. */
export function startApproveRouterCallOptions(
  providers: VaultCallProviders,
  args: StartApproveRouterCircuitArgs,
): CallTxOptions<VaultContract, 'startApproveRouter'> {
  return vaultCallOptions(providers, 'startApproveRouter', [
    args.inIndex,
    evmAddressBytes(args.erc20Address),
  ])
}

export interface StartApproveRouterCircuitArgs extends CallerCircuitArgs {
  readonly inIndex: bigint
  /** The token the router may spend, `0x` plus 40 hex characters. */
  readonly erc20Address: string
}

/** Deployer-gated: the contract refuses any other caller's secret at build time. */
export function startApproveStataCallOptions(
  providers: VaultCallProviders,
  args: StartApproveStataCircuitArgs,
): CallTxOptions<VaultContract, 'startApproveStata'> {
  return vaultCallOptions(providers, 'startApproveStata', [args.inIndex])
}

export interface StartApproveStataCircuitArgs extends CallerCircuitArgs {
  readonly inIndex: bigint
}

export function completeApproveCallOptions(
  providers: VaultCallProviders,
  args: CompleteApproveCircuitArgs,
): CallTxOptions<VaultContract, 'completeApprove'> {
  return vaultCallOptions(providers, 'completeApprove', [args.requestId, args.serializedOutput])
}

export interface CompleteApproveCircuitArgs extends CallerCircuitArgs {
  readonly requestId: Uint8Array
  /** One byte: the attested approve result for an executed approval, ignored for the other verdicts. */
  readonly serializedOutput: Uint8Array
}

/** Deployer-gated: the contract refuses any other caller's secret at build time. */
export function addAllowedTokenCallOptions(
  providers: VaultCallProviders,
  args: AddAllowedTokenCircuitArgs,
): CallTxOptions<VaultContract, 'addAllowedToken'> {
  return vaultCallOptions(providers, 'addAllowedToken', [
    evmAddressBytes(args.erc20Address),
    args.fees,
  ])
}

export interface AddAllowedTokenCircuitArgs extends CallerCircuitArgs {
  /** `0x` plus 40 hex characters. */
  readonly erc20Address: string
  readonly fees: TokenFees
}

/** `completeDeposit` mints to the caller's own public key when no recipient is named. */
const NO_RECIPIENT = {
  is_some: false,
  value: {
    is_left: true,
    left: { bytes: new Uint8Array(32) },
    right: { bytes: new Uint8Array(32) },
  },
}

/**
 * The contract's assert message when the error is the compact runtime refusing a call at build
 * time, which it reports as a plain `Error` whose message it prefixes, or undefined otherwise.
 */
export function circuitAssertMessage(error: unknown): string | undefined {
  if (!(error instanceof Error) || !error.message.startsWith(ASSERT_PREFIX)) return undefined
  return error.message.slice(ASSERT_PREFIX.length)
}

const ASSERT_PREFIX = 'failed assert: '
