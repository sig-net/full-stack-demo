import type {
  SupportedToken,
  VaultTokenFees,
} from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import { formatTokenAmount } from '@/lib/tokens/format-token-amount'

/** The fee of every action that surrenders a vault coin of `token`. */
export function vaultFeeLines(
  token: Pick<SupportedToken, 'symbol' | 'decimals' | 'fees'>,
): VaultFeeLine[] {
  return FEE_ACTIONS.map(([key, action]) => {
    const fee = token.fees[key]
    return {
      action,
      fee: fee === 0n ? 'None' : `${formatTokenAmount(fee, token.decimals)} ${token.symbol}`,
    }
  })
}

/** One action's fee, in whole tokens with the symbol, or `None`. */
export interface VaultFeeLine {
  readonly action: string
  readonly fee: string
}

const FEE_ACTIONS: readonly (readonly [keyof VaultTokenFees, string])[] = [
  ['withdraw', 'Withdraw'],
  ['swap', 'Swap'],
  ['supply', 'Supply'],
  ['redeem', 'Redeem'],
]
