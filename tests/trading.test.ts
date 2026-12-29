import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ammConcentratedPoolV3Abi } from '@ammora-protocol/sdk'
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  zeroAddress,
  type PublicClient,
} from 'viem'
import { client, weth, launch } from '../src/catalog'
import { checkPool, preset, previewQuote, quote, type Market } from '../src/markets'

const curve = launch.factory,
  pool = launch.graduationAdapter,
  base = launch.configRegistry
test('curve percentages cap gross input, pool and sell use full wallet precision', () => {
  const balance = 10n ** 24n + 7n
  for (const p of [10, 25, 50, 100]) {
    assert.equal(preset(balance, p, 101n), (101n * BigInt(p)) / 100n)
    assert.equal(preset(balance, p), (balance * BigInt(p)) / 100n)
    assert.equal(preset(77n, p, 101n), (77n * BigInt(p)) / 100n)
  }
})
test('final curve buy, migration lock, stale intent rejection and pool quotes', async (t) => {
  const m = {
    curve,
    state: { status: 1, baseToken: base, migrationSqrtPrice: 10n, canonicalPool: pool },
    entry: {
      enabled: true,
      config: { migrationMode: 0, collectFeeMode: 0, creatorShareOfNonProtocolBps: 0 },
    },
    snap: { block: 5n },
    symbol: 'TEST',
    decimals: 6,
    sdk: {
      quoteExactInputAtBlock: async (amount: bigint) => ({
        amountIn: 100n,
        amountLeft: amount - 100n,
        amountOut: 80n,
        fee: 1n,
        nextSqrtPrice: 10n,
        asOfBlock: 5n,
      }),
    },
  } as unknown as Market
  const order = { curve, side: 'buy' as const, amount: 200n, slippage: 100 }
  const boundary = await quote(m, order)
  assert.equal(boundary.fill.kind, 'graduation-boundary')
  assert.equal((await quote(m, { ...order, amount: boundary.q.amountIn })).fill.kind, 'full')
  const ready = { ...m, state: { ...m.state, status: 2 } }
  await assert.rejects(quote(ready, order), /not active/)
  const graduated = { ...m, state: { ...m.state, status: 3 }, pool: { address: pool, mode: 0 } }
  await assert.rejects(quote(graduated, order), /Market changed/)
  const values: Record<string, unknown> = {
    isActive: true,
    totalLiquidity: 1000n,
    sqrtPrice: 1n << 64n,
    quoteExactIn: [180n, 2n, 1n],
    collectFeeMode: 0,
  }
  t.mock.method(
    client,
    'readContract',
    async ({ functionName }: { functionName: string }) => values[functionName],
  )
  const buy = await quote(graduated, { ...order, pool })
  assert.equal(buy.q.amountIn, 200n)
  assert.equal(buy.minimum, 178n)
  assert.equal(buy.tokenIn, weth)
  assert.equal((await quote(graduated, { ...order, pool, side: 'sell' })).tokenIn, base)
  await assert.rejects(
    quote({ ...graduated, pool: { address: base, mode: 0 } }, { ...order, pool: base }),
    /Unverified/,
  )
})
test('reject missing pools, unknown models and unreviewed factories', async () => {
  const rpc = { chain: { id: 91342 }, readContract: async () => base } as unknown as PublicClient
  await assert.rejects(checkPool(zeroAddress, base, 0, 1n, rpc), /missing/)
  await assert.rejects(checkPool(pool, base, 9, 1n, rpc), /Unknown/)
  await assert.rejects(checkPool(pool, base, 0, 1n, rpc), /unsupported/)
})

test('a range-limited buy offers a verified amount without changing the order or allowing a partial trade', async (t) => {
  const m = {
    curve,
    pool: { address: pool, mode: 0 },
    state: { status: 3, baseToken: base, canonicalPool: pool },
    entry: { config: { migrationMode: 0 } },
    snap: { block: 5n, hash: '0x1234' },
    symbol: 'TOM',
    decimals: 9,
  } as unknown as Market
  const order = { curve, pool, side: 'buy' as const, amount: 2522144287870336617n, slippage: 100 }
  const max = 201616161616161617n
  const abi = ammConcentratedPoolV3Abi
  const cause = new ContractFunctionRevertedError({
    abi,
    functionName: 'quoteExactIn',
    data: encodeErrorResult({ abi, errorName: 'PriceRangeViolation' }),
  })
  let failure: Error = new BaseError('Quote reverted', { cause })
  let left = order.amount - max
  let partialReads = 0
  t.mock.method(client, 'getBlock', async () => ({ hash: m.snap.hash }))
  t.mock.method(
    client,
    'readContract',
    async (req: { functionName: string; args?: unknown[]; blockNumber: bigint; address: string }) => {
      assert.equal(req.address, pool)
      assert.equal(req.blockNumber, m.snap.block)
      switch (req.functionName) {
        case 'isActive':
          return true
        case 'totalLiquidity':
          return 1000n
        case 'sqrtPrice':
          return 1n << 64n
        case 'collectFeeMode':
          return 0
        case 'quoteExactIn':
          if (req.args?.[1] === order.amount) throw failure
          assert.deepEqual(req.args, [weth, max])
          return [300n, 2n, 10n]
        case 'quoteExactInPartial':
          partialReads++
          assert.deepEqual(req.args, [weth, order.amount])
          return [max, 300n, left, 2n, 10n]
        default:
          assert.fail(req.functionName)
      }
    },
  )
  assert.deepEqual(await previewQuote(m, order), { kind: 'limit', amountIn: max })
  assert.equal(order.amount, 2522144287870336617n)
  await assert.rejects(quote(m, order), /Quote reverted/)
  const smaller = await previewQuote(m, { ...order, amount: max })
  assert.equal(smaller.kind, 'quote')
  assert.equal(smaller.out.q.amountIn, max)
  assert.equal(smaller.out.minimum, 297n)
  await assert.rejects(previewQuote(m, { ...order, side: 'sell' }), /Quote reverted/)
  assert.equal(partialReads, 1)
  left++
  await assert.rejects(previewQuote(m, order), /No smaller buy/)
  failure = new Error('RPC offline')
  await assert.rejects(previewQuote(m, order), /RPC offline/)
  assert.equal(partialReads, 2)
})
