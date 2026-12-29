import {
  ammConcentratedPoolV3Abi,
  ammCompoundingPoolV3Abi,
  buildAmmConcentratedV3ExactInput,
  buildAmmCompoundingV3ExactInput,
  ammoraLaunchPoolV4Abi as curveAbi,
  buildCreateAmmoraV4Launch,
  buildCreateAmmoraV4Config,
  parseAmmoraV4ConfigCreatedReceipt,
  parseAmmoraV4LaunchCreatedReceipt,
  parseAmmoraV4SwapReceipt,
  parseAmmoraV4MigratedReceipt,
  previewAmmoraPoolCreationFeeDistribution,
  previewAmmoraLiquidityMigrationFee,
  type AmmoraV4Config,
} from '@ammora-protocol/sdk'
import {
  parseEventLogs,
  zeroAddress,
  decodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  parseAbi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from 'viem'
import { estimateL1Fee, estimateOperatorFee } from 'viem/op-stack'
import {
  amountText,
  eq,
  eth,
  percentage,
  rates,
  requireThat,
  tokenAmount,
  tokenFields,
  type Pin,
  type TokenInput,
} from './core'
import {
  chain,
  client,
  configAt,
  checkBlock,
  launch,
  simulateProposal,
  snapshot,
  weth,
  type Snapshot,
} from './catalog'
import { allowance, assetBalance, exactFill, market, quote, type Trade } from './markets'
import { confirmOnce, type Payload, type Wallet } from './wallet'

export type Intent =
  | { kind: 'register'; bps: number }
  | { kind: 'launch'; pin: Pin; token: TokenInput }
  | { kind: 'trade'; trade: Trade; approvalFlow?: 'reset' | 'approved' | 'reset-approved' }
  | { kind: 'migrate'; curve: Address; minBlock?: bigint }
  | { kind: 'wrap'; amount: bigint }
export type Row = [string, string]
type SentAction = 'register' | 'launch' | 'approve' | 'reset' | 'swap' | 'migrate' | 'wrap'
type Details = {
  spender?: Address
  poolMode?: number
  display?: {
    inUnit: string
    outUnit: string
    feeUnit: string
    inDecimals: number
    outDecimals: number
    feeDecimals: number
  }
  action: SentAction
  tx: Payload
  title: string
  rows: Row[]
  pin?: Pin
  minimum?: bigint
  curve?: Address
  token?: Address
  asset?: Address
}
export type Plan = Details & {
  account: Address
  intent: Intent
  deadline: bigint
  snap: Snapshot
  expires: number
  gasCost: bigint
  gas: bigint
  l1: bigint
  operatorFee: bigint
  facts: string
}

export function continueAfterApproval(plan: Plan, minimumBlock?: bigint): Intent | undefined {
  if ((plan.action !== 'approve' && plan.action !== 'reset') || plan.intent.kind !== 'trade')
    return undefined
  const approvalFlow =
    plan.action === 'reset'
      ? 'reset'
      : plan.intent.approvalFlow === 'reset'
        ? 'reset-approved'
        : 'approved'
  const minBlock =
    minimumBlock !== undefined &&
    (plan.intent.trade.minBlock === undefined || minimumBlock > plan.intent.trade.minBlock)
      ? minimumBlock
      : plan.intent.trade.minBlock
  return {
    ...plan.intent,
    trade: { ...plan.intent.trade, minBlock },
    approvalFlow,
  }
}

export function validateApprovalContinuation(source: Plan, next: Plan) {
  requireThat(
    (source.action === 'approve' || source.action === 'reset') &&
      source.intent.kind === 'trade' &&
      next.intent.kind === 'trade',
    'Approval continuation does not match a trade.',
  )
  const original = source.intent.trade
  const refreshed = next.intent.trade
  requireThat(
    eq(original.curve, refreshed.curve) &&
      (original.pool || '').toLowerCase() === (refreshed.pool || '').toLowerCase() &&
      original.side === refreshed.side &&
      original.amount === refreshed.amount &&
      original.slippage === refreshed.slippage &&
      eq(source.account, next.account) &&
      source.token &&
      next.token &&
      eq(source.token, next.token) &&
      source.curve &&
      next.curve &&
      eq(source.curve, next.curve) &&
      source.asset &&
      next.asset &&
      eq(source.asset, next.asset) &&
      source.spender &&
      next.spender &&
      eq(source.spender, next.spender),
    'Wallet, token, spender, or trade terms changed after approval. Review the trade again.',
  )
  const expectedAction = source.action === 'reset' ? 'approve' : 'swap'
  requireThat(
    next.action === expectedAction,
    'The confirmed allowance is not ready for the next trade step. No trade was sent.',
  )
  const expectedFlow =
    source.action === 'reset'
      ? 'reset'
      : source.intent.approvalFlow === 'reset'
        ? 'reset-approved'
        : 'approved'
  requireThat(
    next.intent.approvalFlow === expectedFlow,
    'The approval sequence changed. Review the trade again.',
  )
}
const wrapAbi = parseAbi(['function deposit() payable', 'event Deposit(address indexed dst,uint256 wad)'])
function policyRows(c: AmmoraV4Config): Row[] {
  const r = rates(c)
  return [
    ['Total supply', amountText(c.totalSupply, c.tokenDecimals)],
    ['Decimals', String(c.tokenDecimals)],
    ['Quote token', c.quoteToken],
    ['Curve fee', percentage(r.total)],
    ['Owner / creator / protocol', [r.owner, r.creator, r.protocol].map(percentage).join(' / ')],
    ['Owner fee recipient', c.partnerRecipient],
    ['Pool creation fee', eth(c.poolCreationFee)],
    [
      'Graduation target',
      c.migrationQuoteThreshold ? tokenAmount(c.migrationQuoteThreshold) + ' WETH' : 'Price threshold',
    ],
    ['Migration inventory', amountText(c.migrationBaseThreshold, c.tokenDecimals) + ' tokens'],
    ['Migration pool', c.migrationMode === 0 ? 'Concentrated' : 'Compounding'],
    ['Initial pool fee', percentage(c.postMigrationFeeBps)],
    ['LP recipient', c.liquidityDistribution.partner],
    [
      'Permanent LP locks',
      'Partner ' +
        percentage(c.liquidityDistribution.partnerPermanentLockedBps) +
        ' · creator ' +
        percentage(c.liquidityDistribution.creatorPermanentLockedBps),
    ],
    ['Leftover recipient', c.leftoverReceiver],
  ]
}
async function details(account: Address, intent: Intent, s: Snapshot, deadline: bigint): Promise<Details> {
  const block = s.block
  if (intent.kind === 'register') {
    const { id, hash, config, segments } = await simulateProposal(account, intent.bps, block)
    const { data } = buildCreateAmmoraV4Config(config, segments, account)
    return {
      action: 'register',
      title: 'Register launch rules',
      pin: { id, hash },
      tx: { to: launch.configRegistry, data, value: 0n },
      rows: [
        ['Action', 'Register one reusable Config. No token is issued.'],
        ['Owner', account],
        ['Expected ID', '#' + id],
        ['Config hash', hash],
        ['Curve inventory', '800,000,000 tokens'],
        ...policyRows(config),
        ['Protocol migration fee', '0.2% of liquidity at graduation'],
        ['Registration fee', '0 ETH'],
      ],
    }
  }
  if (intent.kind === 'launch') {
    const e = await configAt(intent.pin, block),
      t = tokenFields(intent.token)
    const tx = buildCreateAmmoraV4Launch(
      { ...t, tokenDecimals: e.config.tokenDecimals },
      e.configId,
      e.config.poolCreationFee,
    )
    const split = previewAmmoraPoolCreationFeeDistribution(tx.value)
    return {
      action: 'launch',
      title: 'Launch ' + t.symbol,
      pin: intent.pin,
      tx: { ...tx, to: launch.factory },
      rows: [
        ['Action', 'Create a token and bonding curve. No initial buy.'],
        ['Name', t.name],
        ['Ticker', t.symbol],
        ['Metadata URI', t.metadataURI],
        ['Config', '#' + e.configId],
        ['Config hash', e.configHash],
        ...policyRows(e.config),
        ['Creation split', eth(split.protocolFee) + ' protocol · ' + eth(split.partnerFee) + ' partner'],
      ],
    }
  }
  if (intent.kind === 'wrap') {
    requireThat(intent.amount > 0n, 'Enter a positive amount to wrap.')
    return {
      action: 'wrap',
      title: 'Wrap test ETH',
      tx: {
        to: weth,
        data: encodeFunctionData({ abi: wrapAbi, functionName: 'deposit' }),
        value: intent.amount,
      },
      rows: [
        ['Receive', tokenAmount(intent.amount) + ' WETH'],
        ['Conversion fee', '0 ETH'],
        ['Next', 'Review any trade separately.'],
      ],
    }
  }
  const m = await market(
    intent.kind === 'trade' ? intent.trade.curve : intent.curve,
    s,
    intent.kind === 'trade' ? intent.trade.minBlock : intent.minBlock,
  )
  const { state, curve, entry } = m
  const identity: Row[] = [
    ['Token', state.baseToken],
    ['Curve', curve],
    ['Config', '#' + entry.configId],
    ['Config hash', entry.configHash],
  ]
  if (intent.kind === 'migrate') {
    requireThat(state.status === 2, 'Only a curve that is ready can be migrated.')
    const { transaction } = await m.sdk.planMigrateAtBlock(m.snap.block)
    requireThat(eq(transaction.to, curve) && !transaction.value, 'Unexpected migration target or value.')
    const budget =
      state.migrationQuoteThreshold > 0n && state.quoteReserve > state.migrationQuoteThreshold
        ? state.migrationQuoteThreshold
        : state.quoteReserve
    const quoteFee = (budget * BigInt(entry.config.migrationQuoteFeeBps)) / 10000n
    return {
      action: 'migrate',
      curve,
      token: state.baseToken,
      title: 'Migrate liquidity',
      tx: { to: curve, data: transaction.data, value: 0n },
      rows: [
        ['Action', 'Move eligible curve reserves into the canonical pool.'],
        ...identity,
        ['Quote reserve', tokenAmount(state.quoteReserve) + ' WETH'],
        ['Config migration fee', tokenAmount(quoteFee) + ' WETH'],
        ['Protocol migration fee', '0.2% of migrated liquidity'],
        [
          'Est. protocol on net quote',
          tokenAmount(previewAmmoraLiquidityMigrationFee(budget - quoteFee).protocolFee) + ' WETH',
        ],
        ...policyRows(entry.config),
      ],
    }
  }
  const t = intent.trade,
    out = await quote(m, t)
  exactFill(out)
  const { q, minimum, tokenIn, fees, inUnit, outUnit, sell } = out
  const spender = m.pool?.address ?? curve
  const [balance, permitted] = await Promise.all([
    assetBalance(tokenIn, account, m.snap.block),
    allowance(tokenIn, account, spender, m.snap.block),
  ])
  await checkBlock(m.snap)
  const cost = (n: bigint) => tokenAmount(n, out.feeDecimals) + ' ' + out.feeUnit
  const spent = (n: bigint) => tokenAmount(n, out.inDecimals) + ' ' + inUnit
  const received = (n: bigint) => tokenAmount(n, out.outDecimals) + ' ' + outUnit
  requireThat(balance >= t.amount, 'Insufficient ' + inUnit + '. Balance is ' + spent(balance) + '.')
  const rows: Row[] = [
    ['Pay', spent(t.amount)],
    ['Expected output', received(q.amountOut)],
    ['Minimum received', received(minimum)],
    ['Slippage limit', percentage(t.slippage)],
    ['Trading fee included', cost(q.fee)],
    ...(fees
      ? ([
          ['Owner', cost(fees.partnerFee)],
          ['Creator', cost(fees.creatorFee)],
          ['Protocol', cost(fees.protocolFeeNet)],
          ['Owner fee recipient', state.partnerRecipient],
        ] as Row[])
      : ([
          ['Pool', spender],
          ['Model', m.pool?.mode === 0 ? 'Concentrated' : 'Compounding'],
          ['Price impact', percentage(out.impact)],
        ] as Row[])),
    ...identity,
    ['Input asset', tokenIn],
    ['Current allowance', spent(permitted)],
    ['Recipient', account],
  ]
  if (permitted !== t.amount) {
    const reset = permitted > 0n,
      amount = reset ? 0n : t.amount
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] })
    const resetFlow = intent.approvalFlow === 'reset'
    const step = reset ? 'Step 1 of 3' : resetFlow ? 'Step 2 of 3' : 'Step 1 of 2'
    return {
      action: reset ? 'reset' : 'approve',
      title: reset
        ? `Reset ${inUnit} allowance — Step 1 of 3`
        : `Approve ${inUnit} — ${step}`,
      curve,
      token: state.baseToken,
      asset: tokenIn,
      spender,
      tx: { to: tokenIn, data, value: 0n },
      rows: [
        [
          'This signature',
          reset
            ? `Reset the existing ${inUnit} allowance to zero. No tokens will be ${sell ? 'sold' : 'bought'} yet.`
            : `Allow ${spender} to spend exactly ${spent(amount)}. No tokens will be ${sell ? 'sold' : 'bought'} yet.`,
        ],
        ['Spender', spender],
        ['Approval fee', 'Network fee only'],
        [
          'Next',
          reset
            ? 'After confirmation, exact approval is prepared as Step 2 of 3.'
            : resetFlow
              ? 'After confirmation, a fresh quote and trade preview are prepared as Step 3 of 3.'
              : 'After confirmation, a fresh trade quote is prepared. Confirm the trade separately.',
        ],
        ...rows,
      ],
    }
  }
  const data = m.pool
    ? (m.pool.mode === 0
        ? buildAmmConcentratedV3ExactInput(tokenIn, t.amount, minimum, account, deadline)
        : buildAmmCompoundingV3ExactInput(tokenIn, t.amount, minimum, account, deadline, zeroAddress)
      ).data
    : encodeFunctionData({
        abi: curveAbi,
        functionName: 'swapExactInput',
        args: [t.amount, minimum, sell, false, account, deadline],
      })
  return {
    action: 'swap',
    curve,
    token: state.baseToken,
    asset: tokenIn,
    spender,
    minimum,
    display: {
      inUnit,
      outUnit,
      feeUnit: out.feeUnit,
      inDecimals: out.inDecimals,
      outDecimals: out.outDecimals,
      feeDecimals: out.feeDecimals,
    },
    poolMode: m.pool?.mode,
    tx: { to: spender, data, value: 0n },
    title:
      (sell ? 'Sell ' : 'Buy ') +
      m.symbol +
      (intent.approvalFlow === 'approved'
        ? ' — Step 2 of 2'
        : intent.approvalFlow === 'reset-approved'
          ? ' — Step 3 of 3'
          : ''),
    rows: [
      ...rows,
      ['Expires on-chain', new Date(Number(deadline) * 1000).toISOString()],
      ['Partial fills', 'Off'],
    ],
  }
}

export async function estimate(account: Address, tx: Payload) {
  const args = { ...tx, account }
  const [gas, gasPrice, nonce, sim, balance] = await Promise.all([
    client.estimateGas(args),
    client.getGasPrice(),
    client.getTransactionCount({ address: account }),
    client.call(args),
    client.getBalance({ address: account }),
  ])
  const request = { ...args, chain, gas, nonce, maxFeePerGas: gasPrice, maxPriorityFeePerGas: 0n }
  const [l1, operatorFee] = await Promise.all([
    estimateL1Fee(client, request),
    estimateOperatorFee(client, request),
  ])
  const gasCost = gas * gasPrice + l1 + operatorFee
  requireThat(
    balance >= gasCost + tx.value,
    'Insufficient GIWA Sepolia ETH for value and estimated network fees.',
  )
  return { gas, gasCost, l1, operatorFee, simulation: sim.data }
}
export async function prepare(account: Address, intent: Intent, oldDeadline?: bigint): Promise<Plan> {
  const s = await snapshot()
  const deadline = oldDeadline ?? s.time + 300n
  requireThat(deadline > s.time + 45n, 'The transaction deadline is too close. Preview again.')
  const d = await details(account, intent, s, deadline)
  const [{ gas, gasCost, l1, operatorFee, simulation }] = await Promise.all([
    estimate(account, d.tx),
    checkBlock(s),
  ])
  if (d.action === 'approve' || d.action === 'reset') {
    requireThat(
      simulation && decodeFunctionResult({ abi: erc20Abi, functionName: 'approve', data: simulation }),
      'Approval simulation failed.',
    )
  }
  if (d.action === 'swap' && intent.kind === 'trade') {
    requireThat(simulation, 'Missing swap simulation result.')
    if (d.poolMode !== undefined) {
      const [amountOut] = decodeAbiParameters([{ type: 'uint256' }], simulation)
      requireThat(amountOut >= d.minimum!, 'Pool simulation below reviewed minimum.')
    } else {
      const result = decodeFunctionResult({ abi: curveAbi, functionName: 'swapExactInput', data: simulation })
      requireThat(
        result.amountLeft === 0n && result.amountIn === intent.trade.amount && result.amountOut >= d.minimum!,
        'Trade simulation differs from the reviewed limits.',
      )
    }
  }
  return {
    ...d,
    account,
    intent,
    deadline,
    snap: s,
    expires: Date.now() + 90000,
    gas,
    gasCost,
    l1,
    operatorFee,
    facts: JSON.stringify([d.action, d.rows]),
  }
}
export const submit = (provider: Wallet, plan: Plan, current: () => boolean) =>
  confirmOnce(
    provider,
    plan,
    async () => {
      await checkBlock(plan.snap)
      return prepare(plan.account, plan.intent, plan.deadline)
    },
    current,
  )

export type Result = {
  title: string
  rows: Row[]
  action?: SentAction
  confirmation?: 'confirmed' | 'incomplete'
  pin?: Pin
  token?: Address
  curve?: Address
  asset?: Address
  account?: Address
  creator?: Address
  name?: string
  symbol?: string
  metadataURI?: string
  metadataSyncing?: boolean
  hash: Hex
  blockNumber?: bigint
  createdAt?: number
}
export type ReceiptFailureKind = 'pending' | 'reverted' | 'replaced' | 'cancelled' | 'rpc'

export class ReceiptFailure extends Error {
  constructor(
    readonly kind: ReceiptFailureKind,
    message: string,
  ) {
    super(message)
    this.name = 'ReceiptFailure'
  }
}

function isBlockNotFoundError(error: unknown) {
  const err = error as { name?: string; shortMessage?: string; message?: string }
  return (
    err?.name === 'BlockNotFoundError' ||
    /BlockNotFoundError|Block at number \d+ could not be found/i.test(
      `${err?.shortMessage || ''} ${err?.message || ''}`,
    )
  )
}

function isTemporaryReceiptError(error: unknown) {
  if (error instanceof ReceiptFailure) return error.kind === 'pending' || error.kind === 'rpc'
  const err = error as { name?: string; shortMessage?: string; message?: string }
  const text = `${err?.name || ''} ${err?.shortMessage || ''} ${err?.message || ''}`
  return (
    isBlockNotFoundError(error) ||
    /WaitForTransactionReceiptTimeout|timed?\s*out|timeout|receipt.*not found|transaction.*pending|fetch failed|failed to fetch|network|socket|HTTP request failed|temporarily unavailable|RPC|429|rate limit|too many requests|50[234]/i.test(
      text,
    )
  )
}

export async function retryConfirmationRead<T>(
  request: () => Promise<T>,
  deadline: number,
  now: () => number = Date.now,
  pause: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
): Promise<T> {
  let lastError: unknown
  while (now() < deadline) {
    const started = now()
    try {
      return await request()
    } catch (error) {
      lastError = error
      if (!isTemporaryReceiptError(error)) throw error
    }
    const remaining = deadline - now()
    if (remaining <= 0) break
    const untilNextPoll = Math.max(0, 3000 - (now() - started))
    if (untilNextPoll > 0) await pause(Math.min(untilNextPoll, remaining))
  }
  if (lastError instanceof ReceiptFailure && lastError.kind === 'pending') throw lastError
  throw new ReceiptFailure('pending', 'Transaction confirmation remains unresolved.')
}

export function classifyReceiptFailure(
  error: unknown,
  replacementReason?: 'repriced' | 'replaced' | 'cancelled',
): ReceiptFailure {
  if (replacementReason === 'cancelled')
    return new ReceiptFailure('cancelled', 'The wallet cancelled this transaction. No launch was confirmed.')
  if (replacementReason)
    return new ReceiptFailure(
      'replaced',
      'The submitted transaction was replaced. Check the replacement in your wallet.',
    )
  const err = error as { name?: string; shortMessage?: string; message?: string }
  const text = `${err?.name || ''} ${err?.shortMessage || ''} ${err?.message || ''}`
  if (/revert/i.test(text))
    return new ReceiptFailure('reverted', 'The transaction was mined but reverted. No token was launched.')
  if (
    isBlockNotFoundError(error) ||
    /WaitForTransactionReceiptTimeout|timed out.*wait|receipt.*not found|transaction.*pending/i.test(text)
  )
    return new ReceiptFailure('pending', 'Transaction confirmation is still pending.')
  if (
    /fetch failed|failed to fetch|network|socket|HTTP request failed|temporarily unavailable|RPC/i.test(text)
  )
    return new ReceiptFailure(
      'rpc',
      'GIWA RPC is temporarily unavailable. The transaction hash is saved; check it before retrying.',
    )
  return new ReceiptFailure(
    'rpc',
    'Unable to verify the transaction receipt. Its hash is saved; check the explorer before retrying.',
  )
}

export function parseResult(p: Plan, r: TransactionReceipt): Result {
  const hash = r.transactionHash
  switch (p.action) {
    case 'register': {
      const c = parseAmmoraV4ConfigCreatedReceipt(r, launch.configRegistry)
      requireThat(
        eq(c.owner, p.account) && eq(c.configHash, p.pin!.hash) && eq(c.quoteToken, weth),
        'Registration result differs. Reconcile on the explorer.',
      )
      return {
        title: 'Config registered',
        hash,
        pin: { id: c.configId, hash: c.configHash },
        rows: [
          ['Approved preset', String(c.configId) + ':' + c.configHash],
          ['Next', 'Review your token launch separately.'],
        ],
      }
    }
    case 'launch': {
      const c = parseAmmoraV4LaunchCreatedReceipt(r, launch.factory)
      requireThat(
        c.protocolVersion === 4 &&
          c.receiptBlockNumber === r.blockNumber &&
          eq(c.creator, p.account) &&
          c.configId === p.pin!.id &&
          eq(c.configHash, p.pin!.hash),
        'Launch receipt differs from the Config.',
      )
      requireThat(p.intent.kind === 'launch', 'Launch intent is missing.')
      return {
        title: 'Token launched',
        confirmation: 'confirmed',
        hash,
        token: c.token,
        curve: c.curve,
        creator: c.creator,
        pin: { id: c.configId, hash: c.configHash },
        name: p.intent.token.name.trim(),
        symbol: p.intent.token.ticker.trim().toUpperCase(),
        metadataURI: c.metadataURI,
        rows: [
          ['Token', c.token],
          ['Curve', c.curve],
          ['Creator', c.creator],
        ],
      }
    }
    case 'swap': {
      requireThat(p.intent.kind === 'trade', 'Incorrect receipt type.')
      const t = p.intent.trade,
        v = t.pool
          ? poolReceipt(p, r, t)
          : parseAmmoraV4SwapReceipt(r, t.curve, {
              trader: p.account,
              recipient: p.account,
              baseForQuote: t.side === 'sell',
              requestedAmountIn: t.amount,
              minimumAmountOut: p.minimum,
            })
      requireThat(v.amountLeft === 0n, 'Unexpected partial fill. Check the receipt.')
      const f = p.display!
      return {
        title: 'Trade confirmed',
        hash,
        curve: t.curve,
        rows: [
          ['Input used', tokenAmount(v.consumedAmountIn, f.inDecimals) + ' ' + f.inUnit],
          ['Output', tokenAmount(v.amountOut, f.outDecimals) + ' ' + f.outUnit],
          ['Fee', tokenAmount(v.fee, f.feeDecimals) + ' ' + f.feeUnit],
        ],
      }
    }
    case 'migrate': {
      const m = parseAmmoraV4MigratedReceipt(r, p.tx.to)
      return {
        title: 'Liquidity migrated',
        hash,
        curve: p.curve,
        rows: [['Canonical pool', m.canonicalPool]],
      }
    }
    default:
      return {
        title:
          p.action === 'wrap'
            ? 'ETH wrapped'
            : p.action === 'reset'
              ? 'Allowance cleared'
              : 'Approval confirmed',
        hash,
        rows: [['Next', 'Refresh balances and prepare a fresh quote. No trade has been sent.']],
      }
  }
}
async function verifiedReceipt(p: Plan, hash: Hex, receipt: TransactionReceipt) {
  const [tx, block] = await Promise.all([
    client.getTransaction({ hash }),
    client.getBlock({ blockNumber: receipt.blockNumber }),
  ])
  if (!eq(receipt.blockHash, block.hash))
    throw new ReceiptFailure(
      'pending',
      'The receipt block is no longer canonical. Check the transaction again.',
    )
  requireThat(
    eq(tx.from, p.account) &&
      tx.to &&
      eq(tx.to, p.tx.to) &&
      tx.value === p.tx.value &&
      eq(tx.input, p.tx.data),
    'Cannot match this receipt to your reviewed request.',
  )
  return block
}

async function waitForVerifiedReceipt(p: Plan, hash: Hex, confirmations: 1 | 2, deadline: number) {
  return retryConfirmationRead(async () => {
    let replacementReason: 'repriced' | 'replaced' | 'cancelled' | undefined
    try {
      const receipt = await client.waitForTransactionReceipt({
        hash,
        confirmations,
        pollingInterval: 1000,
        timeout: Math.max(1, Math.min(2000, deadline - Date.now())),
        onReplaced: ({ reason }) => {
          replacementReason = reason
        },
      })
      if (replacementReason) throw classifyReceiptFailure(undefined, replacementReason)
      if (!eq(receipt.transactionHash, hash))
        throw new ReceiptFailure(
          'replaced',
          'The submitted transaction was replaced. Check your wallet activity.',
        )
      const block = receipt.status === 'success' ? await verifiedReceipt(p, hash, receipt) : undefined
      if (confirmations === 1 && p.action === 'swap' && receipt.status === 'success') parseResult(p, receipt)
      return { receipt, block }
    } catch (error) {
      if (replacementReason) throw classifyReceiptFailure(undefined, replacementReason)
      throw error
    }
  }, deadline)
}

export async function reconcile(p: Plan, hash: Hex, onIncluded?: (receipt: TransactionReceipt) => void) {
  const deadline = Date.now() + 120_000
  let included: Awaited<ReturnType<typeof waitForVerifiedReceipt>>
  try {
    included = await waitForVerifiedReceipt(p, hash, 1, deadline)
  } catch (error) {
    if (error instanceof ReceiptFailure) throw error
    throw classifyReceiptFailure(error)
  }
  if (included.receipt.status === 'success') onIncluded?.(included.receipt)

  let confirmed: Awaited<ReturnType<typeof waitForVerifiedReceipt>>
  try {
    confirmed = await waitForVerifiedReceipt(p, hash, 2, deadline)
  } catch (error) {
    if (error instanceof ReceiptFailure) throw error
    throw classifyReceiptFailure(error)
  }
  if (confirmed.receipt.status !== 'success')
    throw new ReceiptFailure('reverted', 'The transaction was mined but reverted. No token was launched.')
  const block = confirmed.block
  requireThat(block, 'The successful receipt block was not verified.')
  let result: Result
  try {
    result = parseResult(p, confirmed.receipt)
  } catch (error) {
    if (p.action !== 'launch') throw error
    result = {
      title: 'Transaction confirmed',
      confirmation: 'incomplete',
      hash,
      pin: p.pin,
      creator: p.account,
      name: p.intent.kind === 'launch' ? p.intent.token.name.trim() : undefined,
      symbol: p.intent.kind === 'launch' ? p.intent.token.ticker.trim().toUpperCase() : undefined,
      metadataURI: p.rows.find(([label]) => label === 'Metadata URI')?.[1],
      metadataSyncing: true,
      rows: [['Status', 'The transaction succeeded. Verified launch details are still syncing.']],
    }
  }
  result.action = p.action
  result.account = p.account
  result.token = result.token ?? p.token
  result.asset = p.asset
  result.curve = result.curve ?? p.curve
  result.blockNumber = confirmed.receipt.blockNumber
  result.createdAt = Number(block.timestamp) * 1000
  if (result.pin && p.action !== 'launch') {
    try {
      await retryConfirmationRead(() => configAt(result.pin!, confirmed.receipt.blockNumber), deadline)
    } catch (error) {
      if (error instanceof ReceiptFailure) throw error
      throw classifyReceiptFailure(error)
    }
  }
  return result
}

function poolReceipt(p: Plan, r: TransactionReceipt, t: Trade) {
  requireThat(
    t.pool && eq(t.pool, p.tx.to) && (p.poolMode === 0 || p.poolMode === 1) && r.status === 'success',
    'Invalid pool receipt.',
  )
  const logs = r.logs.filter((log) => eq(log.address, p.tx.to))
  const events =
    p.poolMode === 0
      ? parseEventLogs({ abi: ammConcentratedPoolV3Abi, eventName: 'Swap', logs })
      : parseEventLogs({ abi: ammCompoundingPoolV3Abi, eventName: 'Swap', logs })
  const v = events[0]?.args
  requireThat(
    events.length === 1 &&
      v &&
      eq(v.sender, p.account) &&
      eq(v.recipient, p.account) &&
      eq(v.tokenIn, p.asset!) &&
      v.amountIn === t.amount &&
      v.amountOut >= p.minimum!,
    'Pool swap event differs from reviewed trade.',
  )
  const fee =
    v.protocolFee +
    v.protocolFee2 +
    v.creatorFee +
    v.referralFee +
    ('lpFee' in v ? v.lpFee : v.claimingFee + v.compoundingFee)
  return { amountLeft: 0n, consumedAmountIn: v.amountIn, amountOut: v.amountOut, fee }
}
