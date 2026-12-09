import { CallerCallBuilder } from '@/lib/midnight/ethereum-erc20-vault/caller-operation/caller-call-builder'
import {
  addAllowedTokenCallOptions,
  type AddAllowedTokenCircuitArgs,
} from '@/lib/midnight/ethereum-erc20-vault/vault-call'

/** The deployer's `addAllowedToken` call as unbound bytes. */
export class AllowTokenCallBuilder extends CallerCallBuilder {
  build(args: AddAllowedTokenCircuitArgs): Promise<string> {
    return this.prove(args, addAllowedTokenCallOptions(this.providers, args))
  }
}
