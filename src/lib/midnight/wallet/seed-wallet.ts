import type { Signature, SignDataOptions } from '@midnight-ntwrk/dapp-connector-api'
import { DustAddress, MidnightBech32m } from '@midnightntwrk/wallet-sdk-address-format'
import { bytesToHex } from '@sig-net/midnight'

import type { MidnightNetworkConfig } from '@/lib/config/midnight-network-config'
import { caughtError, type Logger } from '@/lib/logging/logger'
import { registerNightForDust } from '@/lib/midnight/wallet/register-night-for-dust'
import { signDataPayloadOf, signedMessageOf } from '@/lib/midnight/signed-message'
import { shieldedAddressOf } from '@/lib/midnight/wallet/shielded-address'
import {
  type AccountKeys,
  createWalletAndMidnightProvider,
  deriveAccountKeys,
  finalizeUnboundTransaction,
  totalDust,
  type WalletFacade,
} from '@/lib/midnight/wallet/seed-wallet-facade'
import type {
  OpenedCachedWallet,
  OpenWallet,
} from '@/lib/midnight/wallet/sync-cache/open-cached-wallet'
import type {
  WalletSyncKey,
  WalletSyncStore,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import type { Wallet, WalletAddresses, WalletPublicKeys } from '@/lib/midnight/wallet/wallet'
import {
  type WalletSyncProgress,
  walletSyncProgress,
} from '@/lib/midnight/wallet/wallet-sync-progress'

type State = Awaited<ReturnType<WalletFacade['waitForSyncedState']>>
type SeedWalletProvider = ReturnType<typeof createWalletAndMidnightProvider>
type StateSubscription = ReturnType<ReturnType<WalletFacade['state']>['subscribe']>

const DISCONNECTED = 'Wallet disconnected.'
const SYNCHRONISING = 'Wallet is still synchronising.'

/**
 * Owns seed-derived keys, synchronisation and DUST registration for one disposable wallet
 * session. Registration and the unregistered NIGHT read are the seed wallet's own, outside
 * `Wallet`, since the DApp connector serves neither and a browser wallet registers NIGHT in its
 * own interface.
 */
export class SeedWallet implements Wallet {
  readonly kind = 'seed'
  readonly name = 'Seed wallet'
  private opened?: OpenedCachedWallet
  private facade?: WalletFacade
  private provider?: SeedWalletProvider
  private latestState?: State
  private subscription?: StateSubscription
  private work?: Promise<void>
  private initialising?: Promise<void>
  private stopping?: Promise<void>
  private stopped = false
  private cancel?: () => void
  private walletAddresses?: WalletAddresses
  private keys?: AccountKeys
  /** The registration in flight, so a second click joins it. */
  private registration?: Promise<bigint>
  /** Kept past disconnect, so `disconnectAndForget` knows which saved state to remove. */
  private syncKey?: WalletSyncKey
  private readonly configuration: MidnightNetworkConfig
  /** Cleared after derivation or disconnect. */
  private seed: string
  private readonly cache: SeedWalletCache

  /**
   * Captures startup inputs until explicit initialisation consumes the seed.
   *
   * @param configuration - Validated wallet endpoints and network.
   * @param seed - Transient hex seed.
   * @param cache - Opens the wallet from its saved sync state, and holds that state.
   */
  constructor(configuration: MidnightNetworkConfig, seed: string, cache: SeedWalletCache) {
    this.configuration = configuration
    this.seed = seed
    this.cache = cache
  }

  /**
   * Coalesces concurrent initialisation while allowing disconnect to reject pending callers.
   *
   * @param onProgress - Receives synchronisation progress for this session.
   * @param onAddresses - Receives the public addresses derived for this session.
   * @returns Completion once addresses and balances have synchronised.
   * @throws {Error} If seed derivation, synchronisation or ownership fails.
   */
  initialise(
    onProgress: (progress: WalletSyncProgress) => void = () => undefined,
    onAddresses: (addresses: WalletAddresses) => void = () => undefined,
  ): Promise<void> {
    if (this.stopped) return Promise.reject(new Error(DISCONNECTED))
    if (this.initialising) return this.initialising
    const opening = new AbortController()
    const cancelled = new Promise<never>((_resolve, reject) => {
      this.cancel = () => {
        opening.abort(new Error(DISCONNECTED))
        reject(new Error(DISCONNECTED))
      }
    })
    this.work = this.start(onProgress, onAddresses, opening.signal)
    this.initialising = Promise.race([this.work, cancelled])
    return this.initialising
  }

  private assertActive(): void {
    if (this.stopped) throw new Error(DISCONNECTED)
  }

  private async start(
    onProgress: (progress: WalletSyncProgress) => void,
    onAddresses: (addresses: WalletAddresses) => void,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const keys = deriveAccountKeys(this.seed, this.configuration.networkId)
      this.keys = keys
      this.walletAddresses = Object.freeze({
        shieldedAddress: shieldedAddressOf(keys.shieldedSecretKeys, this.configuration.networkId),
        unshieldedAddress: keys.unshieldedKeystore.getBech32Address().toString(),
        dustAddress: MidnightBech32m.encode(
          this.configuration.networkId,
          new DustAddress(keys.dustSecretKey.publicKey),
        ).toString(),
      })
      this.syncKey = {
        networkId: this.configuration.networkId,
        unshieldedAddress: this.walletAddresses.unshieldedAddress,
      }
      this.seed = ''
      this.assertActive()
      onAddresses(this.walletAddresses)
      const opened = await this.cache.open(
        keys,
        (progress) => {
          if (!this.stopped) onProgress(progress)
        },
        signal,
      )
      this.opened = opened
      const { facade } = opened
      this.facade = facade
      this.assertActive()
      this.provider = createWalletAndMidnightProvider(facade, keys)
      await new Promise<void>((resolve, reject) => {
        this.subscription = facade.state().subscribe({
          next: (state) => {
            if (this.stopped) return
            this.latestState = state
            onProgress(walletSyncProgress(state))
            if (state.isSynced) resolve()
          },
          error: reject,
          complete: () => {
            reject(new Error('Wallet synchronisation ended.'))
          },
        })
        const cancel = this.cancel
        this.cancel = () => {
          cancel?.()
          reject(new Error(DISCONNECTED))
        }
      })
      this.assertActive()
    } catch (error) {
      this.stopped = true
      this.seed = ''
      await this.stopFacade()
      throw error
    }
  }

  private stopFacade(): Promise<void> {
    this.subscription?.unsubscribe()
    this.subscription = undefined
    this.provider = undefined
    this.latestState = undefined
    this.keys = undefined
    this.walletAddresses = undefined
    if (!this.opened) return Promise.resolve()
    this.stopping ??= this.opened.stop()
    return this.stopping
  }

  /** Ends the session and leaves the saved sync state, for a reload to open from. */
  disconnect(): Promise<void> {
    this.stopped = true
    this.seed = ''
    this.cancel?.()
    this.subscription?.unsubscribe()
    this.subscription = undefined
    this.provider = undefined
    this.latestState = undefined
    this.keys = undefined
    this.walletAddresses = undefined
    // A start already in flight can open connections after stop, so teardown awaits it.
    return (this.work ?? Promise.resolve()).catch(() => undefined).then(() => this.stopFacade())
  }

  /**
   * Runs the teardown of `disconnect`, then removes the wallet's saved sync state, for when the
   * page forgets the seed.
   *
   * A remove that fails is logged, and the returned promise still resolves.
   */
  async disconnectAndForget(): Promise<void> {
    await this.disconnect()
    const key = this.syncKey
    if (key === undefined) return
    try {
      await this.cache.store.remove(key)
    } catch (caught) {
      this.cache.logger.warn('wallet sync state not removed', {
        networkId: key.networkId,
        err: caughtError(caught),
      })
    }
  }

  private requireProvider(): SeedWalletProvider {
    this.assertActive()
    if (!this.provider) throw new Error(SYNCHRONISING)
    return this.provider
  }

  private state(): State {
    this.assertActive()
    if (!this.latestState) throw new Error(SYNCHRONISING)
    return this.latestState
  }

  get addresses(): WalletAddresses {
    this.assertActive()
    if (!this.walletAddresses) throw new Error(SYNCHRONISING)
    return this.walletAddresses
  }

  get publicKeys(): WalletPublicKeys {
    this.assertActive()
    if (!this.keys) throw new Error(SYNCHRONISING)
    return {
      coinPublicKey: this.keys.shieldedSecretKeys.coinPublicKey,
      encryptionPublicKey: this.keys.shieldedSecretKeys.encryptionPublicKey,
    }
  }

  /** The seed wallet pays the fee of every transaction it balances, so `payFees: false` is refused. */
  async balanceUnsealedTransaction(
    tx: string,
    options?: { payFees?: boolean },
  ): Promise<{ tx: string }> {
    if (options?.payFees === false) {
      throw new Error('The seed wallet pays the fee of every transaction it balances.')
    }
    return { tx: await finalizeUnboundTransaction(this.requireProvider(), tx) }
  }

  /**
   * Signs the MIP-0031 message of the payload with the unshielded key, the key `addresses`
   * reports, and answers the whole signed message in hex as `data`.
   *
   * @throws {SignDataInvalidRequest} When the data is not what the declared encoding accepts.
   */
  async signData(data: string, options: SignDataOptions): Promise<Signature> {
    const { keys } = this.requireKeys()
    const message = signedMessageOf(signDataPayloadOf(data, options))
    return {
      data: bytesToHex(message),
      signature: keys.unshieldedKeystore.signData(message).value,
      verifyingKey: keys.unshieldedKeystore.getPublicKey().value,
    }
  }

  private requireKeys(): { facade: WalletFacade; keys: AccountKeys } {
    this.assertActive()
    const { facade, keys } = this
    if (!facade || !keys) throw new Error(SYNCHRONISING)
    return { facade, keys }
  }

  /**
   * Registers every NIGHT coin the wallet holds unregistered for DUST generation and resolves
   * with the NIGHT registered in STAR once the wallet's own state holds the registered coins:
   * zero when every coin already was.
   *
   * @throws {Error} If registration or session ownership fails.
   */
  registerNightForDust(): Promise<bigint> {
    this.assertActive()
    this.registration ??= this.register().finally(() => {
      this.registration = undefined
    })
    return this.registration
  }

  private async register(): Promise<bigint> {
    const { facade, keys } = this.requireKeys()
    return registerNightForDust(facade, keys, this.state())
  }

  /** Every shielded coin the wallet holds, the change a transaction in flight returns included. */
  getShieldedBalances(): Promise<Record<string, bigint>> {
    return this.readState((state) =>
      state.shielded.totalCoins.reduce<Record<string, bigint>>(
        (balances, { coin }) => ({
          ...balances,
          [coin.type]: (balances[coin.type] ?? 0n) + coin.value,
        }),
        {},
      ),
    )
  }
  getUnshieldedBalances(): Promise<Record<string, bigint>> {
    return this.readState((state) => state.unshielded.balances)
  }
  /** The balance counts the coins the caller's own transaction in flight spends, and the cap is what every DUST coin the wallet holds can grow to, both in SPECK. */
  getDustBalance(): Promise<{ cap: bigint; balance: bigint }> {
    return this.readState((state) => ({
      cap: state.dust.totalCoins.reduce((sum, coin) => sum + coin.maxCap, 0n),
      balance: totalDust(state.dust),
    }))
  }
  /** Available NIGHT not registered for DUST generation, in STAR. */
  getUnregisteredNightBalance(): Promise<bigint> {
    return this.readState((state) =>
      state.unshielded.availableCoins.reduce(
        (sum, coin) => (coin.meta.registeredForDustGeneration ? sum : sum + coin.utxo.value),
        0n,
      ),
    )
  }

  private readState<Result>(read: (state: State) => Result): Promise<Result> {
    return new Promise((resolve) => {
      resolve(read(this.state()))
    })
  }
}

/** Where a {@link SeedWallet} opens from and keeps its saved sync state. */
export interface SeedWalletCache {
  readonly open: OpenWallet
  /** The store `open` reads and writes, from which a forgotten wallet's state is removed. */
  readonly store: WalletSyncStore
  readonly logger: Logger
}
