'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { type FormEvent, type ReactNode, useState } from 'react'
import { toast } from 'sonner'

import { useCaller } from '@/components/contexts/CallerContext'
import { useConfig } from '@/components/contexts/ConfigContext'
import { useMidnightWallet } from '@/components/contexts/MidnightWalletContext'
import { useVaultReadiness } from '@/components/contexts/VaultReadinessContext'
import { ReadinessChecklist } from '@/components/readiness-checklist'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SUPPORTED_TOKENS_QUERY_KEY } from '@/components/use-supported-tokens'
import type { CallerCallStage } from '@/lib/midnight/ethereum-erc20-vault/caller-operation/run-caller-call'
import { missingReadiness } from '@/lib/midnight/ethereum-erc20-vault/readiness-v1/vault-readiness'
import type { VaultTokenFees } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import { messageOf } from '@/lib/message-of'
import { parseTokenAmount } from '@/lib/tokens/parse-token-amount'
import { allowToken, prepareAllowToken } from '@/server/actions/supported-token-actions'

/**
 * The deployer's control that adds an ERC20 to the vault's allowlist with a fee for each action.
 * The page builds, proves and finalises the `addAllowedToken` call with the wallet paying its
 * fee, and the server submits it and answers once the ledger has its verdict.
 */
export function AllowTokenForm(): ReactNode {
  const { login, vaultSecret } = useCaller()
  const { wallet } = useMidnightWallet()
  const config = useConfig()
  const { checks } = useVaultReadiness()
  const queryClient = useQueryClient()
  const [address, setAddress] = useState('')
  const [feeTexts, setFeeTexts] = useState<Record<keyof VaultTokenFees, string>>(NO_FEE_TEXTS)
  const [stage, setStage] = useState<CallerCallStage | null>(null)
  const erc20Address = EVM_ADDRESS.test(address.trim()) ? address.trim().toLowerCase() : null
  const metadata = useQuery({
    queryKey: ['allow-token-metadata', erc20Address],
    enabled: erc20Address !== null && login !== null,
    retry: false,
    queryFn: async () => {
      if (erc20Address === null || login === null) throw new Error('No token to look up.')
      const result = await prepareAllowToken(await login.credential(), { erc20Address })
      if (!result.ok) throw new Error(result.error)
      return result.inputs
    },
  })
  const fees = metadata.data === undefined ? null : feesOf(feeTexts, metadata.data.decimals)
  const allowing = useMutation({
    mutationFn: async (args: { erc20Address: string; fees: VaultTokenFees }) => {
      if (login === null || wallet === null) {
        throw new Error('No Midnight wallet is connected.')
      }
      if (vaultSecret === null) throw new Error('The vault secret is not set.')
      // Loaded on first use, so a visitor who never allows a token never downloads the call builder and the contract.
      const call =
        await import('@/lib/midnight/ethereum-erc20-vault/supported-token-v1/browser-allow-token-call')
      return call.allowTokenInBrowser({
        actions: { prepareAllowToken, allowToken },
        builder: call.browserAllowTokenCallBuilder(config, window.location.origin),
        wallet,
        login,
        vaultSecret,
        ...args,
        onStage: setStage,
      })
    },
    onSuccess: async (token) => {
      toast.success(`The vault now allows ${token.symbol}.`)
      setAddress('')
      setFeeTexts(NO_FEE_TEXTS)
      await queryClient.invalidateQueries({ queryKey: [SUPPORTED_TOKENS_QUERY_KEY] })
    },
    onError: (error) => {
      toast.error(`Allowing the token failed: ${error.message}`)
    },
    onSettled: () => {
      setStage(null)
    },
  })
  const missing = missingReadiness('allowToken', checks)
  const canAllow =
    wallet !== null &&
    missing.length === 0 &&
    erc20Address !== null &&
    metadata.isSuccess &&
    fees?.ok === true &&
    !allowing.isPending
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!canAllow) return
    allowing.mutate({ erc20Address, fees: fees.fees })
  }
  return (
    <form
      aria-labelledby="allow-token-title"
      className="flex flex-col gap-4 rounded-lg border p-4"
      onSubmit={submit}
    >
      <h3 id="allow-token-title" className="font-bold">
        Allow a token
      </h3>
      {wallet === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          Connect the deployer's Midnight wallet to allow a token.
        </p>
      ) : (
        missing.length > 0 && <ReadinessChecklist checkIds={missing} />
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor="allow-token-address">ERC20 address</Label>
        <Input
          id="allow-token-address"
          className="font-mono"
          placeholder="0x…"
          autoComplete="off"
          spellCheck={false}
          value={address}
          disabled={allowing.isPending}
          aria-invalid={address.trim() !== '' && erc20Address === null}
          onChange={(event) => {
            setAddress(event.target.value)
          }}
        />
        {address.trim() !== '' && erc20Address === null ? (
          <p role="alert" className="text-sm text-destructive">
            Enter 0x followed by 40 hex characters.
          </p>
        ) : metadata.isFetching ? (
          <p role="status" className="text-sm text-muted-foreground">
            Reading the token's contract…
          </p>
        ) : metadata.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {metadata.error.message}
          </p>
        ) : (
          metadata.data !== undefined && (
            <p role="status" className="text-sm">
              {metadata.data.symbol}{' '}
              <span className="text-muted-foreground">
                {metadata.data.name}, {String(metadata.data.decimals)} decimals
              </span>
            </p>
          )
        )}
      </div>
      <fieldset className="flex flex-col gap-2" disabled={allowing.isPending}>
        <legend className="mb-2 text-sm font-medium">
          Fees{metadata.data === undefined ? '' : ` in ${metadata.data.symbol}`}
        </legend>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {FEE_ACTIONS.map(({ action, label }) => (
            <div key={action} className="flex flex-col gap-2">
              <Label htmlFor={`allow-token-fee-${action}`}>{label}</Label>
              <Input
                id={`allow-token-fee-${action}`}
                inputMode="decimal"
                autoComplete="off"
                value={feeTexts[action]}
                aria-invalid={fees?.ok === false && fees.action === action}
                onChange={(event) => {
                  setFeeTexts({ ...feeTexts, [action]: event.target.value })
                }}
              />
            </div>
          ))}
        </div>
        {fees?.ok === false && (
          <p role="alert" className="text-sm text-destructive">
            {fees.error}
          </p>
        )}
      </fieldset>
      {allowing.isPending && stage !== null && (
        <p role="status" className="text-sm text-muted-foreground">
          {STAGE_LABELS[stage]}
        </p>
      )}
      <Button type="submit" className="self-start" disabled={!canAllow}>
        {allowing.isPending && <LoaderCircle className="animate-spin" aria-hidden />}
        Allow token
      </Button>
    </form>
  )
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/

/** The contract holds each fee as a `Uint<64>`. */
const MAX_FEE = 2n ** 64n - 1n

const FEE_ACTIONS: readonly { action: keyof VaultTokenFees; label: string }[] = [
  { action: 'withdraw', label: 'Withdraw' },
  { action: 'swap', label: 'Swap' },
  { action: 'supply', label: 'Supply' },
  { action: 'redeem', label: 'Redeem' },
]

const NO_FEE_TEXTS: Record<keyof VaultTokenFees, string> = {
  withdraw: '0',
  swap: '0',
  supply: '0',
  redeem: '0',
}

const STAGE_LABELS: Record<CallerCallStage, string> = {
  preparing: 'Checking the token',
  building: 'Building and proving the call',
  signing: 'Paying the fee and signing with your wallet',
  recording: 'Submitting the call and waiting for the ledger',
}

type ParsedFees =
  | { readonly ok: true; readonly fees: VaultTokenFees }
  | { readonly ok: false; readonly action: keyof VaultTokenFees; readonly error: string }

/** Each fee in whole tokens read into base units, refused at the first that does not parse or does not fit. */
function feesOf(texts: Record<keyof VaultTokenFees, string>, decimals: number): ParsedFees {
  for (const { action, label } of FEE_ACTIONS) {
    try {
      if (parseTokenAmount(texts[action], decimals) > MAX_FEE) {
        return { ok: false, action, error: `${label} fee: the amount is too large for the vault.` }
      }
    } catch (error: unknown) {
      return { ok: false, action, error: `${label} fee: ${messageOf(error)}` }
    }
  }
  return {
    ok: true,
    fees: {
      withdraw: parseTokenAmount(texts.withdraw, decimals),
      swap: parseTokenAmount(texts.swap, decimals),
      supply: parseTokenAmount(texts.supply, decimals),
      redeem: parseTokenAmount(texts.redeem, decimals),
    },
  }
}
