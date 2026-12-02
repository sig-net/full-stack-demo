import {
  WALLET_SYNC_FORMAT_VERSION,
  type WalletSyncEnvelope,
  walletSyncChecksum,
  walletSyncEnvelopeSchema,
  type WalletSyncIdentity,
  type WalletSyncRefusal,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  snapshotFacts,
  unshieldedInconsistencies,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-snapshot-facts'

/**
 * Checks a stored text against the wallet being opened, with no network access, in this order: it
 * parses as this build's format with every field present, non-empty and nothing else, its checksum
 * seals every other field, and its network, DUST history setting and addresses, the network each
 * snapshot records, the public keys inside each snapshot and the owner of every unshielded UTXO
 * match the wallet, and its unshielded UTXOs agree with its transaction history. The wallet SDK
 * restores another seed's or network's snapshot without complaint, so the facts inside the
 * snapshots are checked here.
 *
 * @param text - The stored text.
 * @param identity - The wallet being opened.
 * @returns The envelope when every check passes, else the first refusal.
 */
export async function checkWalletSyncEnvelope(
  text: string,
  identity: WalletSyncIdentity,
): Promise<{ readonly envelope: WalletSyncEnvelope } | WalletSyncRefusal> {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { rejection: 'unparseable', detail: 'the text is not JSON' }
  }
  if (typeof json !== 'object' || json === null || !('formatVersion' in json)) {
    return { rejection: 'unparseable', detail: 'the text is not an object with a formatVersion' }
  }
  if (json.formatVersion !== WALLET_SYNC_FORMAT_VERSION) {
    return {
      rejection: 'unsupported-format',
      detail: `format ${quoted(JSON.stringify(json.formatVersion))}, this build reads ${String(WALLET_SYNC_FORMAT_VERSION)}`,
    }
  }
  const decoded = walletSyncEnvelopeSchema.safeParse(json)
  if (!decoded.success) {
    return {
      rejection: 'unparseable',
      detail: decoded.error.issues
        .map(
          (issue) =>
            `${issue.path.map((segment) => quoted(String(segment))).join('.') || 'the envelope'}: ${issue.code}`,
        )
        .join(', '),
    }
  }
  const envelope = decoded.data
  if ((await walletSyncChecksum(envelope)) !== envelope.checksum) {
    return {
      rejection: 'checksum-mismatch',
      detail: 'the contents do not match the checksum they were saved with',
    }
  }
  const networkId: string = identity.networkId
  if (envelope.networkId !== networkId) {
    return {
      rejection: 'network-mismatch',
      detail: `written for ${quoted(envelope.networkId)}, opening on ${networkId}`,
    }
  }
  if (envelope.skipLedgerV8DustHistory !== identity.skipLedgerV8DustHistory) {
    return {
      rejection: 'dust-history-setting-mismatch',
      detail: `written with skipLedgerV8DustHistory ${String(envelope.skipLedgerV8DustHistory)}, opening with ${String(identity.skipLedgerV8DustHistory)}`,
    }
  }
  const facts = snapshotFacts(envelope.snapshots)
  if ('rejection' in facts) return facts
  const foreignNetworks = Object.entries(facts.networkIds).filter(([, id]) => id !== networkId)
  if (foreignNetworks.length > 0) {
    return {
      rejection: 'network-mismatch',
      detail: `${foreignNetworks.map(([part, id]) => `the ${part} snapshot was written for ${quoted(id)}`).join(', ')}, opening on ${networkId}`,
    }
  }
  const { addresses } = identity
  const mismatches = [
    envelope.addresses.unshielded === addresses.unshielded ? [] : ['envelope unshielded address'],
    envelope.addresses.shielded === addresses.shielded ? [] : ['envelope shielded address'],
    envelope.addresses.dust === addresses.dust ? [] : ['envelope dust address'],
    facts.coinPublicKey === identity.coinPublicKey ? [] : ['shielded snapshot coin public key'],
    facts.encryptionPublicKey === identity.encryptionPublicKey
      ? []
      : ['shielded snapshot encryption public key'],
    facts.unshieldedAddress === addresses.unshielded ? [] : ['unshielded snapshot address'],
    facts.utxos.every((utxo) => utxo.owner === addresses.unshielded)
      ? []
      : ['unshielded UTXO owner'],
    facts.dustPublicKey === identity.dustPublicKey.toString() ? [] : ['dust snapshot public key'],
  ].flat()
  if (mismatches.length > 0) {
    return {
      rejection: 'identity-mismatch',
      detail: `another wallet's state, mismatched: ${mismatches.join(', ')}`,
    }
  }
  const inconsistencies = unshieldedInconsistencies(facts, addresses.unshielded)
  if (inconsistencies.length > 0) {
    return {
      rejection: 'inconsistent-snapshots',
      detail: `the unshielded snapshot and the transaction history disagree: ${inconsistencies.join(', ')}`,
    }
  }
  return { envelope }
}

/** How many characters of a value read from a stored text a refusal's detail quotes. */
const WALLET_SYNC_QUOTED_LENGTH = 64

/** A value read from a stored text, as a refusal's detail quotes it. */
function quoted(value: string): string {
  return value.length > WALLET_SYNC_QUOTED_LENGTH
    ? `${value.slice(0, WALLET_SYNC_QUOTED_LENGTH)} (cut)`
    : value
}
