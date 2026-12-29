// Public reads and eth_call only. No wallet transport.
import { snapshot, supportedProposals, client, launch } from '../src/catalog'
import { market, quote } from '../src/markets'
import { buildRegisterConfigAndCreateAmmoraV4Launch, buildCreateAmmoraV4Launch } from '@ammora-protocol/sdk'
import { emptyToken, tokenFields } from '../src/core'
import { zeroAddress } from 'viem'
import { prepare } from '../src/plans'
import { strict as assert } from 'node:assert'
const caller = '0x0000000000000000000000000000000000000001'
const block = await snapshot()
console.log('GIWA Sepolia · verified SDK 0.4.4, V4 core, policy & runtimes at', block.block)
const { available, errors } = await supportedProposals(caller)
console.log(
  'Registration simulations, owner bps:',
  available.map((x) => x.bps),
  errors,
)
assert.ok(available.length > 0)
const candidate = available.find((x) => x.bps === 150)
if (candidate) {
  const draft = await prepare(caller, { kind: 'register', bps: 150 })
  assert.equal(draft.pin?.hash, candidate.hash)
  console.log('Simulated registration. Estimated network cost in wei', draft.gasCost)
  const payload = buildRegisterConfigAndCreateAmmoraV4Launch(candidate.config, candidate.segments, {
    ...tokenFields({ ...emptyToken, name: 'Simulation', ticker: 'SIM' }),
    tokenDecimals: 9,
    callback: zeroAddress,
    callbackData: '0x',
  })
  const result = await client.call({
    account: caller,
    to: launch.factory,
    ...payload,
    blockNumber: block.block,
  })
  assert.equal(result.data?.length, 194)
  console.log('Simulated new Config, token and curve in a single eth_call. Wallet writes remain separate.')
}
const target = process.argv[2] || '0x01CA94DEdEa8354e692B528E2A620f4cA93025AB'
const m = await market(target, block)
console.log(
  'Reference market (not an approved launch preset):',
  m.curve,
  m.symbol,
  'status',
  m.state.status,
  'Config',
  m.state.configId,
)
if (m.state.status === 1 && m.entry.enabled) {
  const buy = await quote(m, { curve: m.curve, amount: 10000000000000n, side: 'buy', slippage: 100 })
  assert.ok(buy.q.amountOut >= buy.minimum && buy.minimum > 0n)
  console.log('Buy preview raw', buy.q)
  if (m.state.quoteReserve > 0n) {
    const sell = await quote(m, {
      curve: m.curve,
      amount: 10n ** BigInt(m.decimals),
      side: 'sell',
      slippage: 100,
    })
    assert.ok(sell.q.amountOut >= sell.minimum && sell.minimum > 0n)
    console.log('Sell preview raw', sell.q)
  } else console.log('No WETH in reserve. Use a funded curve for a sell preview.')
}
if (m.entry.enabled && m.entry.config.poolCreationFee === 0n) {
  const fields = tokenFields({ ...emptyToken, name: 'Read only', ticker: 'TEST' })
  const request = buildCreateAmmoraV4Launch({ ...fields, tokenDecimals: m.decimals }, m.entry.configId, 0n)
  const result = await client.call({
    account: caller,
    to: launch.factory,
    ...request,
    blockNumber: block.block,
  })
  assert.equal(result.data?.length, 130)
  console.log('Token and curve creation simulated on a public test Config. Nothing was sent.')
}
