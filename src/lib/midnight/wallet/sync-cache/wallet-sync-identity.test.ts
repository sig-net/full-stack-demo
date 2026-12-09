import { MidnightNetwork } from '@sig-net/midnight'
import { describe, expect, test } from 'vitest'

import type { MidnightNetworkId } from '@/lib/config/midnight-network-config'
import { deriveAccountKeys } from '@/lib/midnight/wallet/seed-wallet-facade'
import type { WalletSyncIdentity } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import { walletSyncIdentityOf } from '@/lib/midnight/wallet/sync-cache/wallet-sync-identity'

const SEED_ONE = `${'00'.repeat(31)}01`
const SEED_TWO = `${'00'.repeat(31)}02`

const identityOf = (
  seed: string,
  networkId: MidnightNetworkId = MidnightNetwork.Undeployed,
  skipLedgerV8DustHistory = true,
): WalletSyncIdentity =>
  walletSyncIdentityOf(deriveAccountKeys(seed, networkId), networkId, skipLedgerV8DustHistory)

/** Every address and public key of an identity, as text. */
const addressesAndKeysOf = (identity: WalletSyncIdentity): string[] => [
  identity.addresses.unshielded,
  identity.addresses.shielded,
  identity.addresses.dust,
  identity.coinPublicKey,
  identity.encryptionPublicKey,
  identity.dustPublicKey.toString(),
]

describe('walletSyncIdentityOf', () => {
  test('derives the same identity twice from one seed', () => {
    const identity = identityOf(SEED_ONE)
    expect(identityOf(SEED_ONE)).toEqual(identity)
    expect(identity.networkId).toBe(MidnightNetwork.Undeployed)
    expect(identity.skipLedgerV8DustHistory).toBe(true)
    expect(identityOf(SEED_ONE, MidnightNetwork.Undeployed, false).skipLedgerV8DustHistory).toBe(
      false,
    )
    for (const value of addressesAndKeysOf(identity)) expect(value).not.toBe('')
    expect(new Set(Object.values(identity.addresses)).size).toBe(3)
  })

  test('two seeds share no address and no key', () => {
    const one = addressesAndKeysOf(identityOf(SEED_ONE))
    const two = addressesAndKeysOf(identityOf(SEED_TWO))
    expect(one.filter((value) => two.includes(value))).toEqual([])
  })

  test.each<{ name: string; networkId: MidnightNetworkId }>([
    { name: 'undeployed', networkId: MidnightNetwork.Undeployed },
    { name: 'preview', networkId: MidnightNetwork.Preview },
    { name: 'preprod', networkId: MidnightNetwork.Preprod },
  ])('the addresses carry the network they were derived for: $name', ({ networkId }) => {
    const { addresses } = identityOf(SEED_ONE, networkId)
    expect(addresses.unshielded.startsWith(`mn_addr_${networkId}1`)).toBe(true)
    expect(addresses.shielded.startsWith(`mn_shield-addr_${networkId}1`)).toBe(true)
    expect(addresses.dust.startsWith(`mn_dust_${networkId}1`)).toBe(true)
  })
})
