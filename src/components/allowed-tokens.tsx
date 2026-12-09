'use client'

import type { ReactNode } from 'react'

import { AllowTokenForm } from '@/components/allow-token-form'
import { useTokenInfoRegistry } from '@/components/contexts/TokenInfoRegistryContext'
import { EthereumAccountLink } from '@/components/ethereum-account-link'
import { TokenIcon } from '@/components/token-icon'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useSupportedTokens } from '@/components/use-supported-tokens'
import { abbreviateHex } from '@/lib/abbreviate-hex'
import type { SupportedToken } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import { vaultFeeLines } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/vault-fee-lines'
import { ORIGIN_NETWORKS } from '@/lib/tokens/token-info'
import { tokenLabel } from '@/lib/tokens/token-label'

/** The ERC20s the vault's allowlist admits, each with the fee the vault takes on every action that surrenders a vault coin of it, and the deployer's form that adds one. */
export function AllowedTokens(): ReactNode {
  const tokens = useSupportedTokens()
  const registry = useTokenInfoRegistry()
  return (
    <section aria-labelledby="allowed-tokens-title" className="flex flex-col gap-4">
      <h2
        id="allowed-tokens-title"
        className="text-base/4.5 font-bold tracking-widest text-subtle-foreground uppercase"
      >
        Allowed tokens
      </h2>
      {tokens.isError ? (
        <p role="alert" className="text-destructive">
          {tokens.error.message}
        </p>
      ) : tokens.isPending ? (
        <p role="status" className="text-muted-foreground">
          Reading the vault's allowlist…
        </p>
      ) : tokens.data.length === 0 ? (
        <p role="status" className="text-muted-foreground">
          The vault allows no tokens.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Token</TableHead>
              <TableHead className="hidden md:table-cell">Contract</TableHead>
              <TableHead className="hidden md:table-cell">Fees</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tokens.data.map((token) => {
              const info = registry.byErc20Address(token.erc20Address)
              const network = info === undefined ? undefined : ORIGIN_NETWORKS[info.origin.kind]
              return (
                <TableRow key={token.erc20Address} className="align-top">
                  <TableCell>
                    <div className="flex items-center gap-2">
                      {info !== undefined && network !== undefined && (
                        <TokenIcon
                          assetSymbol={info.symbol}
                          networkName={network.name}
                          icon={info.icon}
                          networkIcon={network.icon}
                        />
                      )}
                      <div className="flex flex-col">
                        <span>{info === undefined ? token.symbol : tokenLabel(info)}</span>
                        <span className="text-xs text-muted-foreground">{token.name}</span>
                        <TokenContract
                          erc20Address={token.erc20Address}
                          symbol={token.symbol}
                          className="md:hidden"
                        />
                      </div>
                    </div>
                    <TokenFees token={token} className="mt-3 md:hidden" />
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <TokenContract erc20Address={token.erc20Address} symbol={token.symbol} />
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <TokenFees token={token} />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}
      <AllowTokenForm />
    </section>
  )
}

/** Each action's fee on the token, one line per action. */
function TokenFees({
  token,
  className = '',
}: {
  token: SupportedToken
  className?: string
}): ReactNode {
  return (
    <dl
      className={`grid grid-cols-[auto_auto] justify-start gap-x-3 gap-y-0.5 text-sm ${className}`}
    >
      {vaultFeeLines(token).map(({ action, fee }) => (
        <div key={action} className="contents">
          <dt className="text-muted-foreground">{action}</dt>
          <dd className="tabular-nums">{fee}</dd>
        </div>
      ))}
    </dl>
  )
}

/** The token's ERC20 address, abbreviated, with a link to its page on the chain's explorer. */
function TokenContract({
  erc20Address,
  symbol,
  className = '',
}: {
  erc20Address: string
  symbol: string
  className?: string
}): ReactNode {
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      <span className="font-mono text-xs" title={erc20Address}>
        {abbreviateHex(erc20Address)}
      </span>
      <EthereumAccountLink account={erc20Address} label={`${symbol} contract`} />
    </span>
  )
}
