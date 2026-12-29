import {
  AMMORA_FEE_POLICY_VERSION,
  ammoraLaunchConfigRegistryV4Abi,
  assertAmmoraProtocolFeePolicyV1,
  getAmmoraProtocolFeePolicyV1,
  getAmmoraV4ConfigAtBlock,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment as catalog,
  giwaSepoliaAutoRouteRuntimeHashes as runtime,
  resolveAmmoraFinalizedHead,
  verifyAmmoraV4CoreAtBlock,
  type AmmoraV4ConfigSnapshot,
} from '@ammora-protocol/sdk'
import {
  createPublicClient,
  defineChain,
  http,
  keccak256,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem'
import { giwaSepolia } from 'viem/chains'
import { candidates, eq, fixedFee, message, proposal, requireThat, type Pin } from './core'

export const {
  chain: network,
  contracts: {
    launch,
    tokens: { wrappedNative: weth },
  },
} = catalog
export const core = {
  configRegistry: launch.configRegistry,
  launchFactory: launch.factory,
  graduationAdapter: launch.graduationAdapter,
  feePolicy: launch.feePolicy,
}
requireThat(network.id === 91342 && launch.protocolVersion === 4 && weth, 'Wrong Ammora network catalog.')
export const explorer = network.blockExplorerUrl
const rpc = import.meta.env?.VITE_GIWA_RPC?.trim() || network.rpcUrls[0]
export const chain = defineChain({
  id: network.id,
  name: network.name,
  nativeCurrency: network.nativeCurrency,
  rpcUrls: { default: { http: [rpc] } },
  testnet: true,
  contracts: { gasPriceOracle: giwaSepolia.contracts.gasPriceOracle },
})
export const client: PublicClient = createPublicClient({
  chain,
  cacheTime: 0,
  // Group only caller-independent reads at the same block. Simulations always set a caller.
  batch: { multicall: { deployless: true, wait: 12, batchSize: 2048 } },
  ccipRead: false,
  transport: http(rpc, {
    batch: { wait: 24, batchSize: 16 },
    timeout: 14_000,
    retryCount: 1,
    retryDelay: 600,
  }),
})
export type Snapshot = { block: bigint; hash: Hex; time: bigint }
export async function checkNetwork() {
  requireThat(
    (await client.getChainId()) === network.id,
    'RPC returned the wrong chain. Expected GIWA Sepolia (91342).',
  )
}
async function verifyRuntime(account: Address, blockNumber: bigint) {
  const code = await client.getCode({ address: account, blockNumber })
  const expected = (runtime as Record<string, Hex>)[account.toLowerCase()]
  requireThat(
    expected && code && code !== '0x' && eq(keccak256(code), expected),
    'Runtime does not match the SDK catalog for ' + account,
  )
}
export async function snapshot(): Promise<Snapshot> {
  const [, block] = await Promise.all([
    checkNetwork(),
    resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality),
  ])
  const [header, policy] = await Promise.all([
    client.getBlock({ blockNumber: block }),
    getAmmoraProtocolFeePolicyV1(client, launch.feePolicy, block),
    verifyAmmoraV4CoreAtBlock(client, core, block),
    verifyRuntime(launch.factory, block),
    verifyRuntime(weth, block),
  ])
  requireThat(header.hash && header.number === block, 'Cannot verify snapshot block.')
  assertAmmoraProtocolFeePolicyV1(policy)
  return { block, hash: header.hash, time: header.timestamp }
}
export async function checkBlock(s: Snapshot) {
  const h = await client.getBlock({ blockNumber: s.block })
  requireThat(h.hash === s.hash, 'The reviewed block changed. Start a new preview.')
}
export function verifyEntry(e: AmmoraV4ConfigSnapshot, pin: Pin) {
  requireThat(
    e.configId === pin.id && eq(e.configHash, pin.hash),
    'The Config ID or hash does not match the approved preset.',
  )
  requireThat(e.enabled, 'Config #' + pin.id + ' is disabled.')
  requireThat(
    eq(e.feePolicy, launch.feePolicy) && eq(e.feePolicyVersion, AMMORA_FEE_POLICY_VERSION),
    'Unknown fee policy.',
  )
  requireThat(eq(e.config.quoteToken, weth), 'Only the SDK WETH market is supported.')
  requireThat(fixedFee(e.config), 'This launch preset uses a variable fee. Choose a fixed-rate Config.')
  return e
}
export async function configAt(pin: Pin, block: bigint) {
  return verifyEntry(await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, pin.id, block), pin)
}
export async function loadConfigs(allowlist: Pin[]) {
  const { block } = await snapshot()
  const entries: AmmoraV4ConfigSnapshot[] = [],
    errors: string[] = []
  for (const p of allowlist) {
    try {
      entries.push(await configAt(p, block))
    } catch (e) {
      errors.push('#' + p.id + ' · ' + message(e))
    }
  }
  return { entries, errors }
}
export async function simulateProposal(account: Address, bps: number, blockNumber: bigint) {
  const { config, segments } = proposal(account, weth, bps)
  const {
    result: [id, hash],
  } = await client.simulateContract({
    account,
    blockNumber,
    address: launch.configRegistry,
    abi: ammoraLaunchConfigRegistryV4Abi,
    functionName: 'createConfig',
    args: [config, segments, account],
  })
  requireThat(id > 0n && /^0x[0-9a-f]{64}$/i.test(hash), 'Config registration was not accepted.')
  return { id, hash, config, segments, bps }
}
export async function supportedProposals(account: Address) {
  const { block } = await snapshot()
  const probes = await Promise.allSettled(candidates.map((b) => simulateProposal(account, b, block)))
  const available = probes.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))
  const errors = probes.flatMap((x, i) =>
    x.status === 'rejected' ? [candidates[i] / 100 + '% · ' + message(x.reason)] : [],
  )
  return { available, errors }
}
