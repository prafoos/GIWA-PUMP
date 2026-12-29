import {
  AMMORA_PROTOCOL_TRADING_FEE_SHARE_BPS,
  assertAmmoraV4Config,
  buildSingleSegmentCurve,
  concentratedDepositQuote,
  maxBaseOutput,
  previewAmmoraLaunchFeeDistribution,
  type AmmoraV4Config,
  type AmmoraV4ConfigSnapshot,
  type AmmoraV4LaunchCurveState,
} from '@ammora-protocol/sdk'
import {
  formatUnits,
  getAddress,
  isAddress,
  maxUint256,
  parseUnits,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem'

export function requireThat(test: unknown, why: string): asserts test {
  if (!test) throw new Error(why)
}
export const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
export const short = (str: string) => str.slice(0, 6) + '…' + str.slice(-4)
export const tokenAmount = (n: bigint, decimals = 18) => formatUnits(n, decimals)
export const eth = (n: bigint) => tokenAmount(n) + ' ETH'
export const percentage = (bps: number) => Number((bps / 100).toFixed(8)) + '%'
export function amountText(n: bigint, decimals: number) {
  const [whole, fraction] = tokenAmount(n, decimals).split('.')
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? '.' + fraction : '')
}
export const message = (e: unknown) => {
  const err = e as { code?: number; shortMessage?: string; message?: string }
  if (err?.code === 4001) return 'The wallet request was declined.'
  const text = err?.shortMessage || err?.message || 'Request failed. Please try again.'
  if (/fetch failed|failed to fetch|HTTP request failed|network error|request took too long/i.test(text))
    return 'GIWA RPC is unavailable. Check the connection and retry.'
  return text.split('\n')[0].slice(0, 260)
}
export function address(input: string): Address {
  const s = input.trim()
  requireThat(isAddress(s) && !eq(s, zeroAddress), 'Enter a valid nonzero address with a correct checksum.')
  return getAddress(s)
}
export function units(input: string, decimals: number) {
  const value = input.trim()
  requireThat(
    value.length < 100 && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value),
    'Enter a positive decimal amount, such as 0.001.',
  )
  requireThat(
    (value.split('.')[1]?.length || 0) <= decimals,
    'Maximum precision is ' + decimals + ' decimals.',
  )
  const raw = parseUnits(value, decimals)
  requireThat(raw > 0n && raw <= maxUint256, 'Amount is outside the supported range.')
  return raw
}

export type TokenInput = {
  name: string
  ticker: string
  description: string
  image: string
  uri: string
  external: boolean
  website?: string
  telegram?: string
  x?: string
}
export const emptyToken: TokenInput = {
  name: '',
  ticker: '',
  description: '',
  image: '',
  uri: '',
  external: false,
}
function metadataLink(link: string) {
  requireThat(/^(https:\/\/|ipfs:\/\/)[^\s]+$/i.test(link), 'Use an HTTPS or IPFS address.')
  const url = new URL(link)
  requireThat(
    url.hostname && !url.username && !url.password,
    'Enter a public metadata address without credentials.',
  )
  return link
}
export function tokenFields(form: TokenInput) {
  const name = form.name.trim(),
    symbol = form.ticker.trim().toUpperCase()
  const bytes = (s: string) => new TextEncoder().encode(s).length
  requireThat(
    name && bytes(name) <= 32 && !/[\p{Cc}\p{Cf}]/u.test(name),
    'Use a token name between 1 and 32 UTF-8 bytes.',
  )
  requireThat(/^[A-Z0-9]{1,10}$/.test(symbol), 'Use 1–10 letters or numbers for the ticker.')
  const metadataURI = form.external
    ? metadataLink(form.uri.trim())
    : 'data:application/json,' +
      encodeURIComponent(
        JSON.stringify({
          name,
          symbol,
          ...(form.description.trim() ? { description: form.description.trim() } : {}),
          ...(form.image.trim() ? { image: metadataLink(form.image.trim()) } : {}),
          ...(form.website?.trim() ? { website: metadataLink(form.website.trim()) } : {}),
          ...(form.telegram?.trim() ? { telegram: metadataLink(form.telegram.trim()) } : {}),
          ...(form.x?.trim() ? { x: metadataLink(form.x.trim()) } : {}),
        }),
      )
  requireThat(
    bytes(metadataURI) <= 1024,
    'Metadata exceeds 1,024 bytes. Shorten it or use a hosted JSON file.',
  )
  return { name, symbol, metadataURI, creatorMetadataURI: metadataURI }
}

export type Pin = { id: bigint; hash: Hex }
export function pins(raw: string): Pin[] {
  if (!raw.trim()) return []
  const seen = new Set<bigint>()
  const result = raw.split(',').map((item) => {
    const parts = item.trim().match(/^([1-9]\d{0,76}):(0x[0-9a-f]{64})$/i)
    requireThat(parts, 'Each approved launch Config needs a positive ID and a 32-byte hash.')
    const id = BigInt(parts[1])
    requireThat(!seen.has(id), 'Duplicate Config in allowlist.')
    seen.add(id)
    return { id, hash: parts[2].toLowerCase() as Hex }
  })
  requireThat(result.length <= 12, 'Choose at most 12 approved Configs for this launchpad.')
  return result
}
export const pinOf = (entry: AmmoraV4ConfigSnapshot) =>
  String(entry.configId) + ':' + entry.configHash.toLowerCase()
export const preferred = 150
export const candidates = [100, preferred, 200] as const
export function rates(config: AmmoraV4Config) {
  const scale = 100000000n
  const parts = previewAmmoraLaunchFeeDistribution(
    BigInt(config.cliffFeeBps) * scale,
    config.creatorShareOfNonProtocolBps,
    false,
  )
  return {
    owner: Number(parts.partnerFee) / Number(scale),
    creator: Number(parts.creatorFee) / Number(scale),
    protocol: Number(parts.protocolFeeNet) / Number(scale),
    total: config.cliffFeeBps,
  }
}
export const fixedFee = (c: AmmoraV4Config) =>
  !c.dynamicFeeEnabled && !c.rateLimiterEnabled && !c.enableFirstSwapWithMinFee && c.feeNumberOfPeriods === 0
export function preferredConfig(entries: AmmoraV4ConfigSnapshot[]) {
  return entries.find((e) => e.enabled && fixedFee(e.config) && rates(e.config).owner === preferred)
}

// Only proposals. The Registry must simulate each choice successfully before selection.
// Supply, migration inventory and Q64.64 range are coupled, not independent inputs.
export function proposal(owner: Address, weth: Address, ownerBps: number) {
  requireThat(
    candidates.some((bps) => bps === ownerBps),
    'Unsupported owner fee proposal.',
  )
  const totalFee = 250
  const netFee = (totalFee * (10_000 - AMMORA_PROTOCOL_TRADING_FEE_SHARE_BPS)) / 10_000
  const creator = 10_000 - (ownerBps * 10_000) / netFee
  requireThat(
    Number.isInteger(creator) && creator >= 0 && creator <= 10000,
    'Owner target cannot be represented by this schedule.',
  )
  const target = 10n ** 17n,
    sale = 800_000_000n * 10n ** 9n,
    start = 1n << 62n
  const segments = buildSingleSegmentCurve(start, sale, target)
  const end = segments[0].upperSqrtPrice
  const dest = concentratedDepositQuote(
    { sqrtPriceX64: end, sqrtMinPriceX64: start, sqrtMaxPriceX64: 2n * end },
    { quoteAmount: target },
  )
  requireThat(
    maxBaseOutput(segments, start) === sale && dest.quoteAmount === target,
    'Inconsistent graduation reserves.',
  )
  const noVesting = {
    allocationBps: 0,
    bpsPerPeriod: 0,
    numberOfPeriods: 0,
    periodFrequency: 0,
    cliffDuration: 0,
  }
  const config: AmmoraV4Config = {
    quoteToken: weth,
    partnerRecipient: owner,
    poolCreationFee: 0n,
    totalSupply: sale + dest.baseAmount,
    tokenDecimals: 9,
    startSqrtPrice: start,
    cliffFeeBps: totalFee,
    creatorShareOfNonProtocolBps: creator,
    feeNumberOfPeriods: 0,
    feePeriodFrequency: 0,
    feeReductionFactorBps: 0,
    feeSchedulerMode: 0,
    rateLimiterEnabled: false,
    rateLimiterFeeIncrementBps: 0,
    rateLimiterDuration: 0,
    rateLimiterReferenceAmount: 0n,
    dynamicFeeEnabled: false,
    maxVolatilityAccumulator: 0,
    variableFeeControl: 0,
    dynamicFeeBinStepBps: 0,
    dynamicFeeFilterPeriod: 0,
    dynamicFeeDecayPeriod: 0,
    dynamicFeeReductionFactorBps: 0,
    dynamicFeeBinStepQ64: 0n,
    collectFeeMode: 0,
    enableFirstSwapWithMinFee: false,
    migrationQuoteThreshold: target,
    migrationBaseThreshold: dest.baseAmount,
    leftoverReceiver: owner,
    migrationQuoteFeeBps: 0,
    creatorMigrationFeeShareBps: 0,
    postMigrationFeeBps: 100,
    postMigrationCompoundingFeeBps: 0,
    postMigrationCollectFeeMode: 0,
    migrationMode: 0,
    postMigrationSqrtMinPrice: start,
    postMigrationSqrtMaxPrice: end * 2n,
    postMigrationLiquidity: dest.liquidity,
    liquidityDistribution: {
      partner: owner,
      partnerUnlockedBps: 0,
      partnerPermanentLockedBps: 6250,
      creatorPermanentLockedBps: 3750,
      partnerVesting: noVesting,
      creatorVesting: noVesting,
    },
    lockedBaseVesting: {
      cliffUnlockAmount: 0n,
      amountPerPeriod: 0n,
      numberOfPeriods: 0,
      frequency: 0n,
      cliffDuration: 0n,
    },
    postMigrationFeeNumberOfPeriods: 0,
    postMigrationFeePeriodFrequency: 0,
    postMigrationFeeReductionFactorBps: 0,
    postMigrationFeeSchedulerMode: 0,
    activationDelay: 0,
    activationType: 0,
  }
  assertAmmoraV4Config(config, segments)
  requireThat(rates(config).owner === ownerBps, 'Fee policy mismatch.')
  return { config, segments }
}

export function progress(
  s: Pick<
    AmmoraV4LaunchCurveState,
    'status' | 'migrationQuoteThreshold' | 'quoteReserve' | 'sqrtPrice' | 'migrationSqrtPrice'
  >,
) {
  const byQuote = s.migrationQuoteThreshold !== 0n
  const value = byQuote ? s.quoteReserve : s.sqrtPrice,
    target = byQuote ? s.migrationQuoteThreshold : s.migrationSqrtPrice
  const percent =
    s.status === 2 || s.status === 3
      ? 100
      : target === 0n
        ? 0
        : Math.min(100, Number((value * 10000n) / target) / 100)
  return {
    value,
    target,
    percent,
    byQuote,
    stage: ['Pending activation', 'Bonding curve', 'Ready to migrate', 'Graduated'][s.status] || 'Inactive',
  }
}
