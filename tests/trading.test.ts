import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zeroAddress, type PublicClient } from 'viem'
import { client, weth, launch } from '../src/catalog'
import { checkPool, preset, quote, type Market } from '../src/markets'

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
