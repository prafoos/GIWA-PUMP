import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  type Address,
  type Hex,
  type TransactionReceipt,
  encodeAbiParameters,
  decodeFunctionData,
  encodeEventTopics,
  zeroAddress,
} from 'viem'
import {
  AMMORA_FEE_POLICY_VERSION,
  ammoraLaunchFactoryV4Abi,
  buildCreateAmmoraV4Launch,
  giwaSepoliaAutoRouteDeployment as sdk,
  type AmmoraV4ConfigSnapshot,
} from '@ammora-protocol/sdk'
import {
  address,
  amountText,
  candidates,
  emptyToken,
  pins,
  preferredConfig,
  progress,
  proposal,
  rates,
  tokenFields,
  units,
} from '../src/core'
import { launch, network, verifyEntry, weth } from '../src/catalog'
import {
  applyMarketBalanceSnapshot,
  beginMarketBalanceRefresh,
  exactFill,
  fillGuard,
  marketBalanceKey,
  readVerifiedBalances,
  shouldUseBalanceSnapshot,
  type BalanceReader,
  type MarketBalanceRecord,
  type Quote,
} from '../src/markets'
import {
  classifyReceiptFailure,
  continueAfterApproval,
  parseResult,
  ReceiptFailure,
  retryConfirmationRead,
  validateApprovalContinuation,
  type Plan,
} from '../src/plans'
import { confirmOnce, sameReview, type Reviewed, type Wallet } from '../src/wallet'
import {
  collectLaunchPages,
  hydrateLaunchRecords,
  launchHistoryKey,
  mergeLaunchRecords,
  readLaunchHistory,
  writeLaunchHistory,
  type LaunchEvent,
  type LaunchRecord,
} from '../src/launchHistory'

const caller: Address = '0x1000000000000000000000000000000000000001'
const hash: Hex = ('0x' + 'a'.repeat(64)) as Hex
const curveAddress: Address = '0x5000000000000000000000000000000000000001'
const entry = (rate = 150): AmmoraV4ConfigSnapshot => ({
  ...proposal(caller, weth, rate),
  configId: 13n,
  configHash: hash,
  identity: { owner: caller, feeClaimer: caller, createdAtBlock: 45n },
  enabled: true,
  feePolicy: launch.feePolicy,
  feePolicyVersion: AMMORA_FEE_POLICY_VERSION,
  asOfBlock: 47n,
})
const target = { hash, id: 13n }
const balanceReader = (overrides: Partial<BalanceReader> = {}): BalanceReader => ({
  chainId: async () => network.id,
  blockNumber: async () => 100n,
  blockHash: async () => hash,
  nativeBalance: async () => 11n,
  assetBalance: async (asset) => (asset === weth ? 22n : 33n),
  allowance: async () => 44n,
  ...overrides,
})

test('buy, sell, and approval balance refreshes read verified token, WETH, and relevant allowance', async () => {
  for (const inputAsset of [weth, launchToken, weth]) {
    const reads: { asset: Address; block: bigint }[] = []
    const permissions: { asset: Address; spender: Address; block: bigint }[] = []
    const snapshot = await readVerifiedBalances(
      { account: caller, token: launchToken, inputAsset, spender: curveAddress, minimumBlock: 101n },
      balanceReader({
        blockNumber: async () => 99n,
        assetBalance: async (asset, _account, block) => {
          reads.push({ asset, block })
          return asset === weth ? 22n : 33n
        },
        allowance: async (asset, _account, spender, block) => {
          permissions.push({ asset, spender, block })
          return 44n
        },
      }),
      async () => {},
    )
    assert.equal(snapshot.blockNumber, 101n)
    assert.equal(snapshot.native, 11n)
    assert.equal(snapshot.weth, 22n)
    assert.equal(snapshot.token, 33n)
    assert.equal(snapshot.allowance, 44n)
    assert.deepEqual(reads, [
      { asset: weth, block: 101n },
      { asset: launchToken, block: 101n },
    ])
    assert.deepEqual(permissions, [{ asset: inputAsset, spender: curveAddress, block: 101n }])
  }
})

test('balance refresh retries delayed RPC reads and retries if its block hash changes', async () => {
  let tokenReads = 0
  const pauses: number[] = []
  const snapshot = await readVerifiedBalances(
    { account: caller, token: launchToken },
    balanceReader({
      assetBalance: async (asset) => {
        if (asset === launchToken && tokenReads++ === 0) throw new Error('RPC temporarily unavailable')
        return asset === weth ? 22n : 33n
      },
    }),
    async (milliseconds) => {
      pauses.push(milliseconds)
    },
  )
  assert.equal(snapshot.token, 33n)
  assert.deepEqual(pauses, [200])

  let hashes = 0
  const reorgSafe = await readVerifiedBalances(
    { account: caller, token: launchToken },
    balanceReader({
      blockHash: async () => {
        hashes++
        return hashes === 2 ? ('0x' + 'b'.repeat(64)) as Hex : hash
      },
    }),
    async () => {},
  )
  assert.equal(reorgSafe.blockHash, hash)
  assert.equal(hashes, 4)
})

test('balance snapshots preserve valid values, reject older responses, and isolate wallet/token scopes', () => {
  const current: MarketBalanceRecord = {
    chainId: network.id,
    account: caller,
    token: launchToken,
    blockNumber: 110n,
    value: 77n,
    allowance: 55n,
    allowanceAsset: weth,
    spender: curveAddress,
    updating: false,
  }
  const pending = beginMarketBalanceRefresh(current, caller, launchToken)
  assert.equal(pending.value, 77n)
  assert.equal(pending.updating, true)
  const old = {
    chainId: network.id,
    account: caller,
    blockNumber: 105n,
    blockHash: hash,
    native: 1n,
    weth: 2n,
    token: 3n,
    tokenAddress: launchToken,
  }
  assert.equal(shouldUseBalanceSnapshot(current, old), false)
  assert.equal(applyMarketBalanceSnapshot(pending, old).value, 77n)
  assert.equal(
    marketBalanceKey(network.id, caller, launchToken),
    marketBalanceKey(network.id, caller, launchToken),
  )
  assert.notEqual(
    marketBalanceKey(network.id, caller, launchToken),
    marketBalanceKey(network.id, '0x6000000000000000000000000000000000000001' as Address, launchToken),
  )
  assert.notEqual(
    marketBalanceKey(network.id, caller, launchToken),
    marketBalanceKey(network.id, caller, '0x4000000000000000000000000000000000000002' as Address),
  )
})

test('GIWA catalog selects SDK auto-route V4 without hard-coded destinations', () => {
  assert.equal(network.id, 91342)
  assert.equal(launch.protocolVersion, 4)
  assert.equal(launch.factory, sdk.contracts.launch.factory)
  assert.equal(weth, sdk.contracts.tokens.wrappedNative)
})
test('no alternate address formats or zero', () => {
  for (const bad of ['123', zeroAddress, '0xfoo']) assert.throws(() => address(bad))
})
test('reject truncated amounts, exponent notation and overflow', () => {
  assert.equal(units('0.000000001', 9), 1n)
  for (const v of ['0.0000000011', '0', '1e9', '0x1', '-2', 'NaN', '9'.repeat(80)])
    assert.throws(() => units(v, 9))
})
test('supply includes the concentrated pool inventory', () => {
  const { config } = entry()
  assert.equal(config.totalSupply - config.migrationBaseThreshold, 800000000n * 10n ** 9n)
  assert.equal(config.migrationBaseThreshold, 400000000n * 10n ** 9n)
  assert.equal(amountText(config.totalSupply, 9), '1,200,000,000')
  assert.equal(config.migrationQuoteThreshold, 10n ** 17n)
})
test('all proposed rates respect SDK protocol split, recipients are operator-owned', () => {
  for (const rate of candidates) {
    const c = entry(rate).config
    assert.deepEqual(rates(c), { owner: rate, creator: 200 - rate, protocol: 50, total: 250 })
    assert.equal(c.partnerRecipient, caller)
    assert.equal(c.leftoverReceiver, caller)
    assert.equal(c.liquidityDistribution.partner, caller)
  }
  assert.throws(() => proposal(caller, weth, 175))
})
test('allowlist must pin the entire hash and positive ID', () => {
  assert.deepEqual(pins('13:' + hash), [target])
  for (const raw of ['0:' + hash, '13:' + hash + ',13:' + hash, '1', '7:0xabc', '1:' + hash + ','])
    assert.throws(() => pins(raw))
})
test('unsupported owner target waits for an explicit choice', () => {
  assert.equal(preferredConfig([entry(100), entry(200)]), undefined)
  assert.equal(preferredConfig([{ ...entry(), enabled: false }]), undefined)
  const wanted = entry()
  assert.equal(preferredConfig([entry(100), wanted]), wanted)
})
test('disabled or altered Config, wrong policy, variable rate and wrong asset fail closed', () => {
  const e = entry()
  assert.equal(verifyEntry(e, target), e)
  for (const patch of [
    { enabled: false },
    { configHash: '0x00' as Hex },
    { feePolicy: caller },
    { configId: 12n },
    { config: { ...e.config, dynamicFeeEnabled: true } },
    { config: { ...e.config, quoteToken: caller } },
  ])
    assert.throws(() => verifyEntry({ ...e, ...patch }, target))
})
test('inline metadata round-trips safely into the pinned V4 launch', () => {
  const info = tokenFields({
    ...emptyToken,
    name: 'Moon test',
    ticker: 'm00n',
    description: 'Hi & 100%',
    image: 'ipfs://some-image',
  })
  const tx = buildCreateAmmoraV4Launch({ ...info, tokenDecimals: 9 }, 13n, 300n)
  assert.equal(tx.value, 300n)
  const { functionName, args } = decodeFunctionData({ abi: ammoraLaunchFactoryV4Abi, data: tx.data })
  assert.equal(functionName, 'createLaunchWithTokenConfig')
  assert.deepEqual(args, ['Moon test', 'M00N', info.metadataURI, info.metadataURI, 13n, 9])
  const metadata = JSON.parse(decodeURIComponent(info.metadataURI.split(',')[1]))
  assert.equal(metadata.description, 'Hi & 100%')
  assert.equal(metadata.image, 'ipfs://some-image')
})
test('plain hosted metadata and input rejection', () => {
  const f = {
    ...emptyToken,
    name: 'Test',
    ticker: 'TEST',
    external: true,
    uri: 'https://example.org/token.json',
  }
  assert.equal(tokenFields(f).metadataURI, f.uri)
  for (const patch of [
    { name: ' ' },
    { ticker: 'a b' },
    { uri: 'javascript:alert(1)' },
    { uri: 'https://me:secret@example.org/' },
    { uri: ' http://example.org' },
  ])
    assert.throws(() => tokenFields({ ...f, ...patch }))
})
const q = { amountIn: 1000n, amountOut: 1000n, fee: 10n, amountLeft: 0n, nextSqrtPrice: 10n, asOfBlock: 25n }
test('slippage floors without rounding minimum to zero', () => {
  assert.equal(fillGuard(q, false, 50).minimum, 995n)
  assert.equal(fillGuard({ ...q, amountOut: 1n }, true, 200).minimum, 1n)
  assert.throws(() => fillGuard(q, false, 501))
})
test('reject partial sells, dust and over-approval at the graduation boundary', () => {
  const partial = { ...q, amountLeft: 1n }
  assert.throws(() => fillGuard(partial, true, 100))
  assert.throws(() => fillGuard({ ...partial, amountOut: 0n }, false, 100))
  const out = fillGuard(partial, false, 100)
  assert.equal(out.fill.kind, 'graduation-boundary')
  assert.throws(() => exactFill({ ...out, q: partial, inDecimals: 18, inUnit: 'WETH' } as Quote))
})
test('graduation is separate from reaching the target', () => {
  const s = {
    status: 1,
    migrationQuoteThreshold: 200n,
    quoteReserve: 50n,
    sqrtPrice: 1n,
    migrationSqrtPrice: 10n,
  }
  assert.equal(progress(s).percent, 25)
  assert.equal(progress({ ...s, migrationQuoteThreshold: 0n }).percent, 10)
  assert.equal(progress({ ...s, status: 2 }).stage, 'Ready to migrate')
  assert.equal(progress({ ...s, status: 3 }).stage, 'Graduated')
})
const base: Reviewed = {
  account: caller,
  tx: { to: weth, value: 0n, data: '0x1234' },
  facts: 'review',
  gasCost: 100n,
  expires: Date.now() + 100000,
}
function fake() {
  const calls: string[] = []
  const state = { network: '0x164ce', address: caller }
  const w: Wallet = {
    async request({ method, params }) {
      calls.push(method)
      if (method === 'eth_accounts') return [state.address]
      if (method === 'eth_chainId') return state.network
      if (method === 'eth_sendTransaction') {
        assert.deepEqual(params, [
          { chainId: '0x164ce', from: caller, to: weth, value: '0x0', data: '0x1234' },
        ])
        return hash
      }
      throw Error('unexpected method')
    },
  }
  return { calls, state, w }
}
test('no wallet send for stale quote, new target, payload or fee increase', async () => {
  for (const change of [
    { facts: 'changed' },
    { tx: { ...base.tx, to: caller } },
    { tx: { ...base.tx, data: '0x0011' as Hex } },
    { gasCost: 111n },
    { tx: { ...base.tx, value: 1n } },
  ]) {
    const { w, calls } = fake()
    await assert.rejects(() =>
      confirmOnce(
        w,
        base,
        async () => ({ ...base, ...change }),
        () => true,
      ),
    )
    assert.ok(!calls.includes('eth_sendTransaction'))
  }
})
test('account or chain switch during confirmation blocks signature', async () => {
  for (const key of ['network', 'address'] as const) {
    const { w, calls, state } = fake()
    await assert.rejects(() =>
      confirmOnce(
        w,
        base,
        async () => {
          if (key === 'network') state.network = '0x1'
          else state.address = weth
          return base
        },
        () => true,
      ),
    )
    assert.ok(!calls.includes('eth_sendTransaction'))
  }
})
test('cancelled and expired plans never contact the wallet', async () => {
  const { w, calls } = fake()
  await assert.rejects(() =>
    confirmOnce(
      w,
      base,
      async () => base,
      () => false,
    ),
  )
  await assert.rejects(() =>
    confirmOnce(
      w,
      { ...base, expires: 0 },
      async () => base,
      () => true,
    ),
  )
  assert.deepEqual(calls, [])
})
test('one confirmed request sends exactly one reviewed payload', async () => {
  const { w, calls } = fake()
  sameReview(base, base)
  assert.deepEqual(calls, [])
  assert.equal(
    await confirmOnce(
      w,
      base,
      async () => base,
      () => true,
    ),
    hash,
  )
  assert.equal(calls.filter((x) => x === 'eth_sendTransaction').length, 1)
})

test('launch history is wallet isolated and deduplicates token addresses', () => {
  const values = new Map<string, string>()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }
  const a = '0x2000000000000000000000000000000000000001' as Address
  const b = '0x3000000000000000000000000000000000000001' as Address
  const token = '0x4000000000000000000000000000000000000001' as Address
  const record = (wallet: Address): LaunchRecord => ({
    chainId: 91342,
    wallet,
    token,
    curve: '0x5000000000000000000000000000000000000001',
    creator: wallet,
    configId: 13n,
    configHash: hash,
    txHash: hash,
    blockNumber: 100n,
    createdAt: 123,
    metadataURI: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uhhg4f4z/metadata.json',
  })
  writeLaunchHistory(a, [record(a)])
  writeLaunchHistory(a, [record(a), record(a)])
  assert.equal(readLaunchHistory(a).length, 1)
  assert.equal(
    readLaunchHistory(a)[0].metadataURI,
    'ipfs://bafybeigdyrzt5sfp7udm7hu76uhhg4f4z/metadata.json',
  )
  assert.equal(readLaunchHistory(b).length, 0)
  assert.ok(launchHistoryKey(a).includes(a.toLowerCase()))
})

const launchToken = '0x4000000000000000000000000000000000000001' as Address
const launchCurve = '0x5000000000000000000000000000000000000001' as Address
const metadataURI = 'data:application/json,%7B%22name%22%3A%22Moon%20Cat%22%7D'
function historyRecord(wallet: Address, token = launchToken): LaunchRecord {
  return {
    chainId: 91342,
    wallet,
    token,
    curve: launchCurve,
    creator: wallet,
    configId: target.id,
    configHash: hash,
    txHash: hash,
    blockNumber: 100n,
    metadataURI,
  }
}
function launchEvent(
  token = launchToken,
  blockNumber = 100n,
  creator = caller,
  protocolVersion = 4,
): LaunchEvent {
  return {
    args: {
      token,
      curve: launchCurve,
      creator,
      configId: target.id,
      configHash: hash,
      protocolVersion,
      metadataURI,
    },
    transactionHash: hash,
    blockNumber,
  }
}

test('successful V4 launch receipt retains its config pin and metadata URI', () => {
  const topics = encodeEventTopics({
    abi: ammoraLaunchFactoryV4Abi,
    eventName: 'LaunchCreated',
    args: {
      token: launchToken,
      curve: launchCurve,
      creator: caller,
    },
  }).filter((topic): topic is Hex => typeof topic === 'string')
  const eventTopics: [Hex, Hex, Hex, Hex] = [topics[0]!, topics[1]!, topics[2]!, topics[3]!]
  const data = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'bytes32' }, { type: 'uint16' }, { type: 'string' }],
    [target.id, hash, 4, metadataURI],
  )
  const receipt: TransactionReceipt = {
    blockHash: hash,
    blockNumber: 100n,
    contractAddress: null,
    cumulativeGasUsed: 1n,
    effectiveGasPrice: 1n,
    from: caller,
    gasUsed: 1n,
    logs: [
      {
        topics: eventTopics,
        data,
        address: launch.factory,
        blockHash: hash,
        blockNumber: 100n,
        transactionHash: hash,
        transactionIndex: 0,
        logIndex: 0,
        removed: false,
      },
    ],
    logsBloom: ('0x' + '0'.repeat(512)) as Hex,
    status: 'success',
    to: launch.factory,
    transactionHash: hash,
    transactionIndex: 0,
    type: 'legacy',
  }
  const intent: Plan['intent'] = {
    kind: 'launch',
    pin: target,
    token: { ...emptyToken, name: 'Moon Cat', ticker: 'MOON' },
  }
  const plan: Plan = {
    action: 'launch',
    tx: { to: launch.factory, data: '0x', value: 0n },
    title: 'Launch token',
    rows: [],
    pin: target,
    account: caller,
    intent,
    deadline: 0n,
    snap: { block: 99n, hash, time: 99n },
    expires: Date.now() + 10000,
    gasCost: 0n,
    gas: 0n,
    l1: 0n,
    operatorFee: 0n,
    facts: '',
  }
  const result = parseResult(plan, receipt)
  assert.equal(result.confirmation, 'confirmed')
  assert.deepEqual(result.pin, target)
  assert.equal(result.token, launchToken)
  assert.equal(result.metadataURI, metadataURI)
  assert.equal(result.name, 'Moon Cat')
  assert.equal(result.symbol, 'MOON')
})

test('receipt failures distinguish pending, revert, replacement, cancellation, and RPC outage', () => {
  assert.equal(classifyReceiptFailure(new Error('WaitForTransactionReceiptTimeoutError')).kind, 'pending')
  assert.equal(classifyReceiptFailure(new Error('execution reverted')).kind, 'reverted')
  assert.equal(classifyReceiptFailure(new Error('replacement'), 'replaced').kind, 'replaced')
  assert.equal(classifyReceiptFailure(new Error('replacement'), 'cancelled').kind, 'cancelled')
  assert.equal(classifyReceiptFailure(new Error('fetch failed')).kind, 'rpc')
})

test('approval continuation prepares fresh trade steps without changing the reviewed intent', () => {
  const original: Plan['intent'] = {
    kind: 'trade',
    trade: { curve: curveAddress, side: 'buy', amount: 25n, slippage: 75, minBlock: 90n },
  }
  const makePlan = (action: Plan['action'], intent: Plan['intent']): Plan => ({
    action,
    tx: { to: action === 'swap' ? curveAddress : weth, data: '0x', value: 0n },
    title: 'Mock transaction',
    rows: [],
    account: caller,
    intent,
    deadline: 1000n,
    snap: { block: 100n, hash, time: 100n },
    expires: Date.now() + 30_000,
    gasCost: 0n,
    gas: 0n,
    l1: 0n,
    operatorFee: 0n,
    facts: '',
    curve: curveAddress,
    token: launchToken,
    asset: weth,
    spender: curveAddress,
  })

  const approval = makePlan('approve', original)
  const approvedIntent = continueAfterApproval(approval, 105n)
  assert.equal(approvedIntent?.kind, 'trade')
  if (!approvedIntent || approvedIntent.kind !== 'trade') throw new Error('Expected trade continuation')
  assert.equal(approvedIntent.approvalFlow, 'approved')
  assert.equal(approvedIntent.trade.minBlock, 105n)
  validateApprovalContinuation(approval, makePlan('swap', approvedIntent))
  assert.throws(() =>
    validateApprovalContinuation(
      approval,
      makePlan('swap', {
        ...approvedIntent,
        trade: { ...approvedIntent.trade, amount: approvedIntent.trade.amount + 1n },
      }),
    ),
  )

  const reset = makePlan('reset', original)
  const resetIntent = continueAfterApproval(reset, 110n)
  assert.equal(resetIntent?.kind, 'trade')
  if (!resetIntent || resetIntent.kind !== 'trade') throw new Error('Expected reset continuation')
  assert.equal(resetIntent.approvalFlow, 'reset')
  assert.equal(resetIntent.trade.minBlock, 110n)
  const exactApproval = makePlan('approve', resetIntent)
  validateApprovalContinuation(reset, exactApproval)
  const finalIntent = continueAfterApproval(exactApproval, 115n)
  assert.equal(finalIntent?.kind, 'trade')
  if (!finalIntent || finalIntent.kind !== 'trade') throw new Error('Expected final trade continuation')
  assert.equal(finalIntent.approvalFlow, 'reset-approved')
  assert.equal(finalIntent.trade.minBlock, 115n)
  validateApprovalContinuation(exactApproval, makePlan('swap', finalIntent))
})

test('confirmation polling retries transient RPC failures every three seconds and stays pending at deadline', async () => {
  let now = 0
  let calls = 0
  const waits: number[] = []
  const result = await retryConfirmationRead(
    async () => {
      calls++
      if (calls < 3) throw new Error('BlockNotFoundError: Block at number 123 could not be found.')
      return 'verified receipt'
    },
    10000,
    () => now,
    async (milliseconds) => {
      waits.push(milliseconds)
      now += milliseconds
    },
  )
  assert.equal(result, 'verified receipt')
  assert.equal(calls, 3)
  assert.deepEqual(waits, [3000, 3000])

  let pendingNow = 0
  let pendingCalls = 0
  await assert.rejects(
    retryConfirmationRead(
      async () => {
        pendingCalls++
        throw new Error('temporarily unavailable')
      },
      6000,
      () => pendingNow,
      async (milliseconds) => {
        pendingNow += milliseconds
      },
    ),
    (error: unknown) => error instanceof ReceiptFailure && error.kind === 'pending',
  )
  assert.equal(pendingCalls, 2)
})

test('automatic paginated discovery retries RPC errors and deduplicates creator launches', async () => {
  let firstPageCalls = 0
  const pages = await collectLaunchPages(
    caller,
    10n,
    1n,
    async (from) => {
      if (from === 1n && firstPageCalls++ === 0) throw new Error('temporary RPC failure')
      return from === 1n
        ? [launchEvent(launchToken, 2n), launchEvent(launchToken, 4n, caller, 3)]
        : [launchEvent(launchToken, 8n)]
    },
    { pageBlocks: 5n, maxPages: 2, retries: 2, retryDelayMs: 0 },
  )
  assert.equal(pages.pages, 2)
  assert.equal(pages.scannedThrough, 10n)
  assert.equal(pages.records.length, 1)
  assert.equal(pages.records[0].blockNumber, 8n)
  assert.equal(pages.records[0].metadataURI, metadataURI)
})

test('completed launch pages are committed before a later history RPC failure', async () => {
  const committed: LaunchRecord[] = []
  await assert.rejects(
    collectLaunchPages(
      caller,
      10n,
      1n,
      async (from) => {
        if (from > 1n) throw new Error('RPC unavailable')
        return [launchEvent()]
      },
      {
        pageBlocks: 5n,
        maxPages: 2,
        retries: 1,
        onPage: (_through, records) => {
          committed.push(...records)
        },
      },
    ),
    /RPC unavailable/,
  )
  assert.equal(committed.length, 1)
  assert.equal(committed[0].token, launchToken)
})

test('existing unnamed history hydrates ERC-20 identity at the token contract and survives refresh', async () => {
  const values = new Map<string, string>()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }
  const record = historyRecord(caller)
  writeLaunchHistory(caller, [{ ...record, name: 'Launched token' }])
  const existing = readLaunchHistory(caller)[0]
  assert.equal(existing.name, undefined)
  const reads: Array<{ token: Address; block: bigint }> = []
  const [hydrated] = await hydrateLaunchRecords(
    [existing],
    async (token, block) => {
      reads.push({ token, block })
      return { name: 'Moon Cat', symbol: 'MOON', decimals: 9, totalSupply: 1_200_000_000_000_000_000n }
    },
    async () => {},
  )
  assert.deepEqual(reads, [{ token: launchToken, block: 100n }])
  assert.equal(hydrated.name, 'Moon Cat')
  assert.equal(hydrated.symbol, 'MOON')
  assert.equal(hydrated.decimals, 9)
  writeLaunchHistory(caller, [hydrated])
  assert.equal(readLaunchHistory(caller)[0].name, 'Moon Cat')
})

test('one failed token metadata read does not block other wallet records', async () => {
  const first = historyRecord(caller, launchToken)
  const second = historyRecord(caller, '0x4000000000000000000000000000000000000002' as Address)
  const records = await hydrateLaunchRecords(
    [first, second],
    async (token) => {
      if (token === first.token) throw new Error('temporary RPC failure')
      return { name: 'Second Token', symbol: 'SECOND', decimals: 9, totalSupply: 5n }
    },
    async () => {},
  )
  assert.equal(records[0].token, first.token)
  assert.equal(records[0].name, undefined)
  assert.equal(records[1].name, 'Second Token')
  assert.equal(records[1].symbol, 'SECOND')
})

test('stale history responses preserve hydrated token identity and wallet isolation', () => {
  const hydrated = { ...historyRecord(caller), name: 'Moon Cat', symbol: 'MOON', decimals: 9, totalSupply: 4n }
  const older = historyRecord(caller)
  const merged = mergeLaunchRecords([hydrated, older])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].name, 'Moon Cat')
  assert.equal(merged[0].symbol, 'MOON')
  assert.equal(mergeLaunchRecords([hydrated, historyRecord('0x6000000000000000000000000000000000000001' as Address)]).length, 2)
})

test('late metadata RPC responses cannot replace a newer hydrated record', async () => {
  const older = historyRecord(caller)
  const delayed = hydrateLaunchRecords(
    [older],
    async () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ name: 'Late RPC name', symbol: 'LATE', decimals: 9, totalSupply: 8n }), 20),
      ),
    async () => {},
  )
  const newer = {
    ...older,
    name: 'Fresh RPC name',
    symbol: 'FRESH',
    decimals: 9,
    totalSupply: 9n,
  }
  const [late] = await delayed
  const merged = mergeLaunchRecords([newer, late])
  assert.equal(merged[0].name, 'Fresh RPC name')
  assert.equal(merged[0].symbol, 'FRESH')
})
