import type {
  WalletSyncKey,
  WalletSyncStore,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'

/** A {@link WalletSyncStore} in the page's IndexedDB, where each call is one transaction on its own connection. */
export class IndexedDbWalletSyncStore implements WalletSyncStore {
  private readonly factory: IDBFactory

  constructor(factory: IDBFactory) {
    this.factory = factory
  }

  async read(key: WalletSyncKey): Promise<string | undefined> {
    let text: string | undefined
    await this.transact('readonly', (store) => {
      const request = store.get(entryKeyOf(key))
      request.onsuccess = () => {
        const value: unknown = request.result
        text = typeof value === 'string' ? value : undefined
      }
    })
    return text
  }

  write(key: WalletSyncKey, text: string): Promise<void> {
    return this.transact('readwrite', (store) => {
      store.put(text, entryKeyOf(key))
    })
  }

  remove(key: WalletSyncKey): Promise<void> {
    return this.transact('readwrite', (store) => {
      store.delete(entryKeyOf(key))
    })
  }

  /** Clears the saved state of every wallet and network at once. */
  removeAll(): Promise<void> {
    return this.transact('readwrite', (store) => {
      store.clear()
    })
  }

  private async transact(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => void,
  ): Promise<void> {
    const database = await openBrowserDatabase(this.factory)
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(WALLET_SYNC_STATES_STORE, mode)
        transaction.oncomplete = () => {
          resolve()
        }
        transaction.onerror = () => {
          reject(new Error('wallet sync state transaction failed', { cause: transaction.error }))
        }
        transaction.onabort = () => {
          reject(
            new Error('wallet sync state transaction was aborted', { cause: transaction.error }),
          )
        }
        run(transaction.objectStore(WALLET_SYNC_STATES_STORE))
      })
    } finally {
      database.close()
    }
  }
}

/** The demo's own IndexedDB database, shared by everything the page keeps there. */
export const BROWSER_DATABASE_NAME = 'full-stack-demo'

/** The object store of saved sync states, keyed by `[networkId, unshieldedAddress]`. */
export const WALLET_SYNC_STATES_STORE = 'wallet-sync-states'

const BROWSER_DATABASE_VERSION = 1

function openBrowserDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(BROWSER_DATABASE_NAME, BROWSER_DATABASE_VERSION)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(WALLET_SYNC_STATES_STORE)
    }
    request.onsuccess = () => {
      resolve(request.result)
    }
    request.onerror = () => {
      reject(new Error('browser database could not be opened', { cause: request.error }))
    }
    request.onblocked = () => {
      reject(new Error('browser database open was blocked by another connection'))
    }
  })
}

function entryKeyOf(key: WalletSyncKey): [string, string] {
  return [key.networkId, key.unshieldedAddress]
}
