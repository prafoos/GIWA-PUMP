import { isHex, numberToHex, type Address, type Hex } from 'viem'
import { address, eq, requireThat } from './core'
import { network } from './catalog'

export interface Wallet {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
  on?(event: string, listener: (data: unknown) => void): void
  removeListener?(event: string, listener: (data: unknown) => void): void
}
export function injected() {
  return (window as Window & { ethereum?: Wallet }).ethereum
}
export async function connection(provider: Wallet, ask = false) {
  const accounts = await provider.request({ method: ask ? 'eth_requestAccounts' : 'eth_accounts' })
  const chain = await provider.request({ method: 'eth_chainId' })
  requireThat(Array.isArray(accounts) && accounts.length, 'Connect an unlocked browser wallet first.')
  return { account: address(accounts[0]), chain: Number(chain) }
}
export async function switchNetwork(provider: Wallet) {
  const chainId = numberToHex(network.id)
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] })
  } catch (err) {
    if ((err as { code: number }).code !== 4902) throw err
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId,
          chainName: network.name,
          nativeCurrency: { ...network.nativeCurrency },
          rpcUrls: [...network.rpcUrls],
          blockExplorerUrls: [network.blockExplorerUrl],
        },
      ],
    })
  }
  return connection(provider)
}

export type Payload = { to: Address; data: Hex; value: bigint }
export type Reviewed = { account: Address; tx: Payload; facts: string; expires: number; gasCost: bigint }
export function sameReview(initial: Reviewed, latest: Reviewed) {
  requireThat(
    eq(initial.account, latest.account) &&
      eq(initial.tx.to, latest.tx.to) &&
      initial.tx.data === latest.tx.data &&
      initial.tx.value === latest.tx.value &&
      initial.facts === latest.facts,
    'The plan, fee or quote changed. Review the new transaction before signing.',
  )
  requireThat(
    latest.gasCost * 100n <= initial.gasCost * 110n,
    'Network fee estimate increased by more than 10%. Preview again.',
  )
}
// This is the single write boundary. Call only from the explicit review-dialog confirmation.
export async function confirmOnce(
  provider: Wallet,
  initial: Reviewed,
  refresh: () => Promise<Reviewed>,
  isCurrent: () => boolean,
) {
  function guard() {
    requireThat(isCurrent() && Date.now() < initial.expires, 'Preview expired or cancelled. Review again.')
  }
  async function check() {
    guard()
    const { account, chain } = await connection(provider)
    requireThat(
      chain === network.id && eq(initial.account, account),
      'Wallet or network changed. Reconnect and preview again.',
    )
    guard()
  }
  await check()
  sameReview(initial, await refresh())
  await check()
  guard()
  const { to, data, value } = initial.tx
  const hash = await provider.request({
    method: 'eth_sendTransaction',
    params: [
      {
        chainId: numberToHex(network.id),
        from: initial.account,
        to,
        data,
        value: numberToHex(value),
      },
    ],
  })
  requireThat(
    typeof hash === 'string' && isHex(hash) && hash.length === 66,
    'Wallet did not return a valid hash. Check wallet activity before retrying.',
  )
  return hash
}
