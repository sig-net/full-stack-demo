# Decisions

This file records why the demo is built as it is where a maintainer would otherwise undo a choice
or ask about it. Each entry states the decision, why it was made and, where it costs something,
what it gives up.

## The cache is the demo's own port of midnight-integration's wallet cache

The wallet sync cache in `src/lib/midnight/wallet/sync-cache/` is the demo's own port of the
verification in `packages/signet-contract-deploy/src/plumbing/wallet-cache.ts` of
`sig-net/midnight-integration`, at commit 2aa5922, and it is free to drift from it. The file
handling of that module is not ported, since the demo keeps its states in Postgres and
IndexedDB.

Why: the upstream module is young and still changing, half of it is file handling the demo does
not use, and the demo's needs are expected to diverge. A package of its own would cost more than
the verification it shares is worth.

Gives up: a fix made upstream does not reach the demo by itself. Someone has to read the
upstream module and carry a fix across by hand.

## Server wallets save to Postgres and the page to IndexedDB

The relayer and the local NIGHT faucet save their sync states in the server's Postgres database,
in the table `midnight_wallet_sync_states_v1`, as a resource with the shared repository's
`create`, `get`, `update` and `search`. A removed state keeps its row with a null text. The page
saves its state in IndexedDB, in the demo's own database `full-stack-demo` and its object store
`wallet-sync-states`.

Why: a deployed container's disk does not survive a restart, and the database does. The
repositories of the demo have no delete, and one wallet has one writer, so a write is a read
followed by a create or an update. The browser database is named for the demo, not for the
cache, since the page may keep more there later.

Gives up: a removed state leaves an empty row behind, one per wallet and network.

## The checksum catches damage, not a deliberate edit

A saved state carries a plain SHA-256 checksum over every other field. It catches a damaged or
carelessly edited state, and not a deliberate edit that updates the checksum as well.

Why: someone able to edit the store can already do worse than forge a state, and a forged state
still has to pass the identity, chain and restore checks.

Gives up: a saved state is not authenticated. The cache trusts that whoever can write its store
means the wallet no harm.

## DUST sync starts at the ledger 9 upgrade

Every demo wallet is built with `skipLedgerV8DustHistory` set, so its DUST sync starts at the
chain's ledger 9 upgrade.

Why: it removes most of the DUST sync, and the demo's Activity table reads the demo's own
database, not the wallet's DUST history.

Gives up: the wallet holds no DUST history from before the upgrade. A state saved under the
other setting is refused, since a restore cannot change it.

## DUST syncs from the indexer's projections

From the ledger 9 upgrade on, every demo DUST wallet syncs from the indexer's DUST projections
(the wallet SDK's event-less sync), which fetch the wallet's own generations and nullifiers and
the collapsed commitment tree, and never replays the chain's DUST ledger events.

Why: applying every DUST ledger event costs the time of the sync. On preprod on 2026-12-08 a
fresh wallet's DUST synced in 49.7 s from the projections, where the deployed relayer had applied
about 60 events a second from about 420,000.

Gives up: the SDK's projections sync never hands over to a later protocol variant, so a ledger
upgrade after ledger 9 needs a demo release that builds its DUST wallet for it.

## DUST nullifier lookups use anonymity level 2

The projections sync finds a wallet's DUST spends by asking the indexer for every spend whose
nullifier starts with a prefix of the wallet's own. Every demo DUST wallet sets the SDK's
`anonymityLevel` to 2 (`DUST_NULLIFIER_ANONYMITY_LEVEL`), which on preprod sends a 2-byte prefix.

Why: at the SDK's default of 7 the prefix is 1 byte, and on preprod on 2026-12-08 one lookup
matched 4,585 spends, 26 MB with their transactions, in 63 s. A wallet holding 2 DUST UTXOs did
not sync within 240 s at level 7, and synced in 65 s at level 2.

Gives up: the indexer sees a longer prefix of each nullifier the wallet looks up, so the wallet
hides among about 4 other DUST spends on preprod instead of about 1,000.

## The shielded wallet starts after DUST's first pass

Every demo facade holds its shielded wallet's start until the DUST wallet has completed its first
sync pass (`startAfterDustFirstPass`), while the unshielded wallet starts at once.

Why: the page applies every wallet's sync on its main thread. On 2026-12-08, on a workstation
against preprod, a fresh shielded event replay kept that thread busy for 14.4 s of every 15 s,
and a fresh DUST wallet syncing alongside it took between 125 and 153 s. Held back, the shielded
wallet left DUST to sync in 50 s. A swap pays its fee in DUST, so DUST is the wallet to have
first.

Gives up: the shielded sync starts one DUST pass later, about 50 s for a fresh wallet and a few
seconds for a restored one.

## The token allowance is submitted while the deployer waits

`SupportedTokenService.allowToken` submits the deployer's finalised `addAllowedToken` call to the
node itself and answers only once the ledger has its verdict. No resource, transaction row or
activity entry records the call.

Why: allowing a token is one deployer call with no Ethereum side and no MPC round trip, and the
vault's allowlist is its complete record. A stored operation would add a table, a state machine
and a resolver to answer a question the ledger already answers.

Gives up: a call whose verdict takes longer than the two-minute wait is refused while it may
still land, and a server restart during the wait loses the answer. In both cases the allowlist,
read again on reload, shows whether it landed.

## A refused state is always removed

A saved state that fails any check is removed from its store, whatever the kind of refusal and
whatever the network, a chain mismatch on a deployed network included, and the wallet syncs from
scratch. The one case that leaves the state is not a refusal: on a deployed network a seen block
past the tip fails the open, since only an indexer still catching up explains it.

Why: midnight-integration's cache removes it too, the writer would replace it within one interval of the sync that
follows anyway, and a state removed in error costs one sync from scratch.

Gives up: a state refused by a fault of the cache is gone, and with it the evidence beyond what
the warning logged.

## The cache never stops a wallet from starting

A store that cannot be read, or from which a refused state cannot be removed, is logged as a
warning, and the wallet opens and syncs from scratch. A chain that cannot be read fails the open
and leaves the state in place.

Why: the cache must never be the reason a wallet fails to start. An unreadable chain says nothing
about the state, and it would fail the sync as well.

Gives up: a store that has broken shows only as warnings and slower starts, never as a failure.

## The page forgets every saved state when it forgets the seed

Whenever the page forgets the seed (the user's disconnect, a failed connection), it ends the
wallet and then clears every saved state in its store, whether or not a wallet was built and
whether or not its teardown succeeded. A tab that finds the stored seed cleared or replaced by
another tab disconnects its own wallet and clears again. A reload keeps the state.

Why: once the seed is forgotten no balance data should stay behind. The page holds one wallet at
a time, and a removal keyed by a wallet that was never built, or skipped by a failed teardown,
would leave a state in the store. Without the tab rule, a second tab would write the state back after
the first tab's disconnect removed it, and another tab can clear the seed and install a new one
before this tab looks.

Gives up: a disconnect costs the next connection of the same seed a sync from scratch.

## Log lines quote nothing of a saved state

A store's failure is logged by the kind of its error, never by its message. A refusal quotes at
most 64 characters of any value read from a stored state, and a snapshot the SDK cannot restore
is refused with a fixed text that names the part and the kind of the SDK's error.

Why: a failed Postgres write's message holds the whole saved state, a transaction included, a
failed read's holds the wallet's address, and the SDK's parser error quotes the serialised
transaction it was given. The demo never logs a transaction body.

Gives up: the log line alone does not show what in a state was wrong beyond its first 64
characters. Reading the stored text itself is the way to see more.

## The writer never replaces a readable state with an unreadable one

When the captured snapshots do not record their own identity, network and cursor, the writer
logs a warning and writes nothing, so the last readable saved state stays. midnight-integration's cache
writes them.

Why: a change in the shape of the SDK's snapshots would otherwise replace every good saved state,
without a word, with one the next start refuses.

Gives up: while the SDK's snapshots cannot be read, the saved state falls behind the running
wallet, and the next start resumes from further back.
