import {
  AMMORA_FEE_POLICY_VERSION,
  AmmoraV4LaunchCurveClient,
  ammConcentratedPoolV3Abi,
  ammCompoundingPoolV3Abi,
  resolveDammV2PoolProvenance,
  giwaSepoliaAutoRoutePoolProfiles,
  createAmmoraDeploymentSource,
  giwaSepoliaAutoRouteDeployment,
  ammoraLaunchFactoryV4Abi,
  classifyAmmoraV4ExactInputFill,
  getAmmoraV4ConfigAtBlock,
  maxBaseOutput,
  previewAmmoraLaunchFeeDistribution,
  type AmmoraV4ExactInputQuote,
} from '@ammora-protocol/sdk'
import { BaseError, ContractFunctionRevertedError, erc20Abi, zeroAddress, type Address, type Hex } from 'viem'
import { address, eq, requireThat, short, tokenAmount } from './core'
import { checkBlock, client, core, launch, network, snapshot, weth, type Snapshot } from './catalog'
import { hydrateLaunchRecord, mergeLaunchRecords, type LaunchRecord } from './launchHistory'

const factory = { abi: ammoraLaunchFactoryV4Abi, address: launch.factory }
const knownLaunchBlocks = new Map<string, bigint>()
export const assetBalance = (asset: Address, account: Address, blockNumber?: bigint) =>
  client.readContract({
    address: asset,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [account],
    blockNumber,
  })
export const allowance = (asset: Address, account: Address, spender: Address, blockNumber?: bigint) =>
  client.readContract({
    address: asset,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [account, spender],
    blockNumber,
  })

export type BalanceReadScope = {
  account: Address
  token?: Address
  inputAsset?: Address
  spender?: Address
  minimumBlock?: bigint
}

export type VerifiedBalances = {
  chainId: number
  account: Address
  blockNumber: bigint
  blockHash: Hex
  native: bigint
  weth: bigint
  token?: bigint
  tokenAddress?: Address
  inputAsset?: Address
  spender?: Address
  allowance?: bigint
}

export type MarketBalanceRecord = {
  chainId: number
  account: Address
  token: Address
  blockNumber: bigint
  value?: bigint
  allowance?: bigint
  allowanceAsset?: Address
  spender?: Address
  updating: boolean
  error?: string
}

export const marketBalanceKey = (chainId: number, account: Address, token: Address) =>
  `${chainId}:${account.toLowerCase()}:${token.toLowerCase()}`

export function shouldUseBalanceSnapshot(
  current: Pick<VerifiedBalances, 'chainId' | 'account' | 'blockNumber'> | undefined,
  incoming: Pick<VerifiedBalances, 'chainId' | 'account' | 'blockNumber'>,
) {
  return (
    !current ||
    current.chainId !== incoming.chainId ||
    !eq(current.account, incoming.account) ||
    current.blockNumber <= incoming.blockNumber
  )
}

export function beginMarketBalanceRefresh(
  current: MarketBalanceRecord | undefined,
  account: Address,
  token: Address,
): MarketBalanceRecord {
  return {
    ...current,
    chainId: network.id,
    account,
    token,
    blockNumber: current?.blockNumber ?? 0n,
    updating: true,
    error: undefined,
  }
}

export function applyMarketBalanceSnapshot(
  current: MarketBalanceRecord | undefined,
  incoming: VerifiedBalances,
): MarketBalanceRecord {
  requireThat(incoming.tokenAddress, 'A market token address is required for this balance snapshot.')
  if (
    current &&
    current.chainId === incoming.chainId &&
    eq(current.account, incoming.account) &&
    eq(current.token, incoming.tokenAddress) &&
    current.blockNumber > incoming.blockNumber
  )
    return { ...current, updating: false, error: undefined }
  return {
    chainId: incoming.chainId,
    account: incoming.account,
    token: incoming.tokenAddress,
    blockNumber: incoming.blockNumber,
    value: incoming.token,
    allowance: incoming.allowance,
    allowanceAsset: incoming.inputAsset,
    spender: incoming.spender,
    updating: false,
  }
}

export type BalanceReader = {
  chainId(): Promise<number>
  blockNumber(): Promise<bigint>
  blockHash(blockNumber: bigint): Promise<Hex | undefined>
  nativeBalance(account: Address, blockNumber: bigint): Promise<bigint>
  assetBalance(asset: Address, account: Address, blockNumber: bigint): Promise<bigint>
  allowance(asset: Address, account: Address, spender: Address, blockNumber: bigint): Promise<bigint>
}

const rpcBalanceReader: BalanceReader = {
  chainId: () => client.getChainId(),
  blockNumber: () => client.getBlockNumber(),
  blockHash: async (blockNumber) => {
    const block = await client.getBlock({ blockNumber })
    return block.number === blockNumber ? (block.hash ?? undefined) : undefined
  },
  nativeBalance: (account, blockNumber) => client.getBalance({ address: account, blockNumber }),
  assetBalance,
  allowance,
}

export async function readVerifiedBalances(
  scope: BalanceReadScope,
  reader: BalanceReader = rpcBalanceReader,
  pause: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
): Promise<VerifiedBalances> {
  requireThat(
    Boolean(scope.inputAsset) === Boolean(scope.spender),
    'Balance allowance reads require both the input asset and spender.',
  )
  requireThat((await reader.chainId()) === network.id, 'Balance RPC returned the wrong network.')
  const waits = [200, 400]
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const head = await reader.blockNumber()
      const blockNumber =
        scope.minimumBlock !== undefined && scope.minimumBlock > head ? scope.minimumBlock : head
      const blockHash = await reader.blockHash(blockNumber)
      requireThat(blockHash, 'Cannot verify the balance read block.')
      const [native, wethBalance, token, permitted] = await Promise.all([
        reader.nativeBalance(scope.account, blockNumber),
        reader.assetBalance(weth, scope.account, blockNumber),
        scope.token
          ? reader.assetBalance(scope.token, scope.account, blockNumber)
          : Promise.resolve(undefined),
        scope.inputAsset && scope.spender
          ? reader.allowance(scope.inputAsset, scope.account, scope.spender, blockNumber)
          : Promise.resolve(undefined),
      ])
      requireThat(
        (await reader.blockHash(blockNumber)) === blockHash,
        'The balance read block changed during the request.',
      )
      return {
        chainId: network.id,
        account: scope.account,
        blockNumber,
        blockHash,
        native,
        weth: wethBalance,
        token,
        tokenAddress: scope.token,
        inputAsset: scope.inputAsset,
        spender: scope.spender,
        allowance: permitted,
      }
    } catch (error) {
      lastError = error
      if (attempt < waits.length) await pause(waits[attempt])
    }
  }
  throw lastError ?? new Error('Unable to verify current wallet balances.')
}

export async function recent(additional: LaunchRecord[] = []) {
  const { block } = await snapshot()
  const records: LaunchRecord[] = []
  const range = 5000n
  const total = 25000n
  const start = block > total ? block - total : 0n
  for (let from = start; from <= block; from += range) {
    const to = from + range - 1n > block ? block : from + range - 1n
    try {
      const events = await client.getContractEvents({
        ...factory,
        eventName: 'LaunchCreated',
        strict: true,
        fromBlock: from,
        toBlock: to,
      })
      records.push(
        ...events
          .filter((event) => event.args.protocolVersion === 4)
          .map(({ args, blockNumber, transactionHash }) => ({
            chainId: 91342,
            wallet: args.creator,
            token: args.token,
            curve: args.curve,
            creator: args.creator,
            configId: args.configId,
            configHash: args.configHash,
            txHash: transactionHash,
            blockNumber,
            metadataURI: args.metadataURI,
          })),
      )
    } catch (e) {
      if (/429|rate limit|too many/i.test(String(e))) await new Promise((resolve) => setTimeout(resolve, 900))
    }
  }
  const newest = mergeLaunchRecords([...records, ...additional]).slice(0, 12)
  for (const record of [...records, ...additional]) {
    knownLaunchBlocks.set(record.token.toLowerCase(), record.blockNumber)
    knownLaunchBlocks.set(record.curve.toLowerCase(), record.blockNumber)
  }
  return Promise.all(
    newest.map(async (record) => {
      const identity = await hydrateLaunchRecord(record)
      return {
        token: record.token,
        curve: record.curve,
        creator: record.creator,
        configId: record.configId,
        configHash: record.configHash,
        protocolVersion: 4 as const,
        blockNumber: record.blockNumber,
        transactionHash: record.txHash,
        name: identity.name || short(record.token),
        symbol: identity.symbol || '',
        metadataURI: record.metadataURI || '',
      }
    }),
  )
}

async function launchMetadataUri(token: Address, blockNumber: bigint) {
  try {
    const events = await client.getContractEvents({
      ...factory,
      eventName: 'LaunchCreated',
      args: { token },
      strict: true,
      fromBlock: 0n,
      toBlock: blockNumber,
    })
    const launchEvent = [...events]
      .reverse()
      .find((event) => event.args.protocolVersion === 4 && eq(event.args.token, token))
    return launchEvent?.args.metadataURI
  } catch {
    return undefined
  }
}

export class PoolVerificationError extends Error {}
export async function checkPool(
  pool: Address,
  base: Address,
  mode: number,
  blockNumber: bigint,
  rpc = client,
) {
  requireThat(mode === 0 || mode === 1, 'Unknown pool model.')
  requireThat(!eq(pool, zeroAddress), 'Graduated pool address is missing.')
  const kind = mode === 0 ? 'concentrated' : 'compounding'
  const arg = {
    address: pool,
    abi: mode === 0 ? ammConcentratedPoolV3Abi : ammCompoundingPoolV3Abi,
    blockNumber,
  }
  const [proof, t, q] = await Promise.all([
    resolveDammV2PoolProvenance(rpc, pool, kind, {
      blockNumber,
      profiles: giwaSepoliaAutoRoutePoolProfiles,
      deploymentSource: createAmmoraDeploymentSource([giwaSepoliaAutoRouteDeployment]),
    }),
    rpc.readContract({ ...arg, functionName: 'baseToken' }),
    rpc.readContract({ ...arg, functionName: 'quoteToken' }),
  ])
  requireThat(
    proof.profile.executionEnabled &&
      eq(proof.factory, mode === 0 ? launch.concentratedFactory : launch.compoundingFactory) &&
      eq(t, base) &&
      eq(q, weth),
    'Graduation pool does not match this market.',
  )
  return { address: pool, mode }
}

export async function market(input: string, s?: Snapshot, atLeastBlock?: bigint) {
  const target = address(input)
  const baseSnapshot = s ?? (await snapshot())
  const minimumBlock = atLeastBlock ?? knownLaunchBlocks.get(target.toLowerCase())
  const header =
    minimumBlock !== undefined && minimumBlock > baseSnapshot.block
      ? await client.getBlock({ blockNumber: minimumBlock })
      : undefined
  const snap: Snapshot = header
    ? { block: minimumBlock ?? baseSnapshot.block, hash: header.hash, time: header.timestamp }
    : baseSnapshot
  requireThat(snap.hash, 'Cannot verify the market block.')
  const blockNumber = snap.block
  const [foundCurve, foundToken] = await Promise.all([
    client.readContract({ ...factory, functionName: 'curveForToken', args: [target], blockNumber }),
    client.readContract({ ...factory, functionName: 'tokenForCurve', args: [target], blockNumber }),
  ])
  const curve = eq(foundCurve, zeroAddress) ? target : foundCurve
  const base = eq(foundToken, zeroAddress) ? target : foundToken
  requireThat(
    !eq(base, curve),
    'No V4 launch here at the confirmed block. Check the address or retry after 12 blocks.',
  )
  const sdk = new AmmoraV4LaunchCurveClient(client, curve, core)
  const token = { address: base, abi: erc20Abi, blockNumber }
  const [state, back, forward, name, symbol, decimals, metadataURI] = await Promise.all([
    sdk.getStateAtBlock(blockNumber),
    client.readContract({ ...factory, functionName: 'tokenForCurve', args: [curve], blockNumber }),
    client.readContract({ ...factory, functionName: 'curveForToken', args: [base], blockNumber }),
    client.readContract({ ...token, functionName: 'name' }),
    client.readContract({ ...token, functionName: 'symbol' }),
    client.readContract({ ...token, functionName: 'decimals' }),
    launchMetadataUri(base, blockNumber),
  ])
  requireThat(
    eq(base, back) &&
      eq(curve, forward) &&
      eq(state.baseToken, base) &&
      eq(state.quoteToken, weth) &&
      eq(state.graduationAdapter, launch.graduationAdapter) &&
      eq(state.feePolicy, launch.feePolicy) &&
      state.feePolicyVersion === AMMORA_FEE_POLICY_VERSION &&
      state.asOfBlock === blockNumber,
    'This is not an authenticated WETH curve on the selected V4 deployment.',
  )
  const entry = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, state.configId, blockNumber)
  requireThat(
    eq(entry.config.quoteToken, weth) &&
      eq(entry.feePolicy, state.feePolicy) &&
      eq(entry.config.partnerRecipient, state.partnerRecipient) &&
      entry.config.tokenDecimals === decimals &&
      entry.config.migrationQuoteThreshold === state.migrationQuoteThreshold,
    'Curve and registry configuration differ.',
  )
  const pool =
    state.status === 3
      ? await checkPool(state.canonicalPool, base, entry.config.migrationMode, blockNumber).catch((cause) => {
          throw new PoolVerificationError('Canonical pool verification failed. Trading disabled.', { cause })
        })
      : undefined
  return {
    pool,
    sdk,
    curve,
    state,
    entry,
    snap,
    name: name.slice(0, 48),
    symbol: symbol.slice(0, 16),
    decimals,
    metadataURI,
  }
}
export type Market = Awaited<ReturnType<typeof market>>
export type Side = 'buy' | 'sell'
export type Trade = {
  pool?: Address
  curve: Address
  side: Side
  amount: bigint
  slippage: number
  minBlock?: bigint
}
export function fillGuard(q: AmmoraV4ExactInputQuote, sell: boolean, slippage: number) {
  requireThat(Number.isInteger(slippage) && slippage >= 0 && slippage <= 500, 'Choose 0–5% slippage.')
  const fill = classifyAmmoraV4ExactInputFill(q, sell)
  requireThat(
    q.amountOut > 0n && fill.kind !== 'terminal-dust',
    'This amount would return no tokens. Stop before approval.',
  )
  requireThat(fill.kind !== 'partial', 'A partial sale is not allowed. Reduce the amount.')
  const minimum = (q.amountOut * BigInt(10000 - slippage)) / 10000n
  return { fill, minimum: minimum || 1n }
}
export async function quote(m: Market, t: Trade) {
  const { state, entry, curve, snap, sdk } = m,
    sell = t.side === 'sell'
  requireThat(
    eq(t.curve, curve) && t.amount > 0n && t.pool === m.pool?.address,
    'Market changed. Get a new quote.',
  )
  if (m.pool) {
    requireThat(
      state.status === 3 &&
        eq(state.canonicalPool, m.pool.address) &&
        entry.config.migrationMode === m.pool.mode,
      'Unverified pool.',
    )
    return poolQuote(m, m.pool, t)
  }
  requireThat(
    eq(t.curve, curve) && state.status === 1 && entry.enabled,
    'This curve is not active or its Config is disabled.',
  )
  const q = await sdk.quoteExactInputAtBlock(t.amount, sell, snap.block)
  requireThat(
    q.asOfBlock === snap.block && q.amountIn + q.amountLeft === t.amount,
    'Quote snapshot mismatch.',
  )
  const { fill, minimum } = fillGuard(q, sell, t.slippage)
  if (!sell && q.nextSqrtPrice < state.migrationSqrtPrice) {
    requireThat(
      maxBaseOutput(entry.segments, q.nextSqrtPrice) > 0n,
      'This buy could strand the last fill. Change the input.',
    )
  }
  const baseFee = !sell && entry.config.collectFeeMode === 1
  const fees = previewAmmoraLaunchFeeDistribution(q.fee, entry.config.creatorShareOfNonProtocolBps, false)
  return {
    impact: undefined,
    q,
    fill,
    minimum,
    fees,
    sell,
    feeUnit: baseFee ? m.symbol : 'WETH',
    feeDecimals: baseFee ? m.decimals : 18,
    inUnit: sell ? m.symbol : 'WETH',
    outUnit: sell ? 'WETH' : m.symbol,
    inDecimals: sell ? m.decimals : 18,
    outDecimals: sell ? 18 : m.decimals,
    tokenIn: sell ? state.baseToken : weth,
  }
}
export type Quote = Awaited<ReturnType<typeof quote>>

// UI only. Transaction planning continues to call quote() with the user's exact input.
export async function previewQuote(m: Market, t: Trade) {
  try {
    return { kind: 'quote' as const, out: await quote(m, t) }
  } catch (error) {
    if (
      t.side !== 'buy' ||
      m.pool?.mode !== 0 ||
      !(error instanceof BaseError) ||
      !error.walk(
        (cause) =>
          cause instanceof ContractFunctionRevertedError && cause.data?.errorName === 'PriceRangeViolation',
      )
    )
      throw error

    // Inspect the range boundary without enabling partial execution or changing the order.
    const target = { address: m.pool.address, abi: ammConcentratedPoolV3Abi, blockNumber: m.snap.block }
    const [amountIn, amountOut, left, fee] = await client.readContract({
      ...target,
      functionName: 'quoteExactInPartial',
      args: [weth, t.amount],
    })
    requireThat(
      amountIn > 0n && amountOut > 0n && left > 0n && amountIn + left === t.amount && fee < amountIn,
      'No smaller buy could be verified. Refresh the market or try a smaller amount.',
    )
    const [[output, cost]] = await Promise.all([
      client.readContract({ ...target, functionName: 'quoteExactIn', args: [weth, amountIn] }),
      checkBlock(m.snap),
    ])
    requireThat(output === amountOut && cost === fee, 'Pool quotes disagree. Refresh the market.')
    return { kind: 'limit' as const, amountIn }
  }
}

export function exactFill(out: Quote) {
  requireThat(
    out.fill.kind === 'full',
    'This buy exceeds the curve. Preview the exact remaining input of ' +
      tokenAmount(out.q.amountIn, out.inDecimals) +
      ' ' +
      out.inUnit +
      ' first.',
  )
}

export function preset(balance: bigint | undefined, percent: number, capacity?: bigint) {
  if (balance === undefined) return 0n
  return ((capacity !== undefined && capacity < balance ? capacity : balance) * BigInt(percent)) / 100n
}

async function poolQuote(m: Market, pool: NonNullable<Market['pool']>, t: Trade) {
  const sell = t.side === 'sell',
    tokenIn = sell ? m.state.baseToken : weth
  const target = { address: pool.address, blockNumber: m.snap.block }
  const common = { ...target, abi: pool.mode === 0 ? ammConcentratedPoolV3Abi : ammCompoundingPoolV3Abi }
  const [active, price, liquidity] = await Promise.all([
    client.readContract({ ...common, functionName: 'isActive' }),
    client.readContract({ ...common, functionName: 'sqrtPrice' }),
    client.readContract({ ...common, functionName: 'totalLiquidity' }),
  ])
  requireThat(active && price > 0n && liquidity > 0n, 'Pool is inactive or has no liquidity.')
  requireThat(Number.isInteger(t.slippage) && t.slippage >= 0 && t.slippage <= 500, 'Invalid slippage.')
  let amountOut: bigint,
    fee: bigint,
    baseFee = false
  if (pool.mode === 0) {
    const arg = { ...target, abi: ammConcentratedPoolV3Abi }
    const [[output, cost], mode] = await Promise.all([
      client.readContract({ ...arg, functionName: 'quoteExactIn', args: [tokenIn, t.amount] }),
      client.readContract({ ...arg, functionName: 'collectFeeMode' }),
    ])
    requireThat(mode === 0 || mode === 1, 'Unsupported pool fee mode.')
    amountOut = output
    fee = cost
    baseFee = sell && mode === 0
  } else {
    const [output, f] = await client.readContract({
      ...target,
      abi: ammCompoundingPoolV3Abi,
      functionName: 'quoteExactInDetailed',
      args: [tokenIn, t.amount, zeroAddress],
    })
    amountOut = output
    fee = f.protocol + f.protocol2 + f.creator + f.referral + f.claiming + f.compounding
  }
  requireThat(amountOut > 0n, 'Pool cannot fill this order.')
  // Compare execution before fees with the marginal quote/base price in raw units.
  const squared = price * price,
    scale = 1n << 128n
  const spot = (sell && !baseFee ? t.amount : t.amount - fee) * (sell ? squared : scale)
  const actual = (sell && !baseFee ? amountOut + fee : amountOut) * (sell ? scale : squared)
  requireThat(spot > 0n, 'Input does not cover the fee.')
  const impact = Number(spot > actual ? ((spot - actual) * 10000n + spot - 1n) / spot : 0n)
  return {
    impact,
    q: { amountIn: t.amount, amountOut, fee, amountLeft: 0n },
    fill: { kind: 'full' as const },
    minimum: (amountOut * BigInt(10000 - t.slippage)) / 10000n || 1n,
    fees: undefined,
    sell,
    tokenIn,
    feeUnit: baseFee ? m.symbol : 'WETH',
    feeDecimals: baseFee ? m.decimals : 18,
    inUnit: sell ? m.symbol : 'WETH',
    outUnit: sell ? 'WETH' : m.symbol,
    inDecimals: sell ? m.decimals : 18,
    outDecimals: sell ? 18 : m.decimals,
  }
}
