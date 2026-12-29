import {
  ammoraLaunchFactoryV4Abi,
  giwaSepoliaAutoRouteDeployment,
  parseAmmoraV4LaunchCreatedReceipt,
  parseAmmoraV4ConfigCreatedReceipt,
} from '@ammora-protocol/sdk'
import { erc20Abi, type Address, type Hex } from 'viem'
import { client, launch, snapshot } from './catalog'
import { eq } from './core'

export type LaunchRecord = {
  chainId: number
  wallet: Address
  token: Address
  curve: Address
  creator: Address
  configId: bigint
  configHash: Hex
  txHash: Hex
  blockNumber: bigint
  createdAt?: number
  name?: string
  symbol?: string
  decimals?: number
  totalSupply?: bigint
  metadataURI?: string
}

export type LaunchEvent = {
  args: {
    token: Address
    curve: Address
    creator: Address
    configId: bigint
    configHash: Hex
    protocolVersion: number
    metadataURI: string
  }
  transactionHash: Hex
  blockNumber: bigint
}

const initialLookback = 50_000n
const pageSize = 5_000n
const maxPagesPerSync = 10
const syncing = new Map<string, Promise<LaunchRecord[]>>()
const addressPattern = /^0x[0-9a-f]{40}$/i
const hashPattern = /^0x[0-9a-f]{64}$/i

export const launchHistoryKey = (wallet: Address) =>
  `gp.launches.v1.91342.${launch.factory.toLowerCase()}.${wallet.toLowerCase()}`
export const launchHistoryCursorKey = (wallet: Address) =>
  `${launchHistoryKey(wallet)}.cursor`

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function toBigInt(value: unknown): bigint | undefined {
  try {
    if (typeof value === 'bigint' || typeof value === 'string' || typeof value === 'number')
      return BigInt(value)
  } catch {
    return undefined
  }
  return undefined
}

function usefulName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.trim().toLowerCase() !== 'launched token'
}

function decodeRecord(value: unknown): LaunchRecord | undefined {
  if (!isRecord(value)) return undefined
  const configId = toBigInt(value.configId)
  const blockNumber = toBigInt(value.blockNumber)
  const totalSupply = value.totalSupply === undefined ? undefined : toBigInt(value.totalSupply)
  if (
    value.chainId !== 91342 ||
    typeof value.wallet !== 'string' ||
    !addressPattern.test(value.wallet) ||
    typeof value.token !== 'string' ||
    !addressPattern.test(value.token) ||
    typeof value.curve !== 'string' ||
    !addressPattern.test(value.curve) ||
    typeof value.creator !== 'string' ||
    !addressPattern.test(value.creator) ||
    typeof value.configHash !== 'string' ||
    !hashPattern.test(value.configHash) ||
    typeof value.txHash !== 'string' ||
    !hashPattern.test(value.txHash) ||
    configId === undefined ||
    blockNumber === undefined
  )
    return undefined

  return {
    chainId: 91342,
    wallet: value.wallet as Address,
    token: value.token as Address,
    curve: value.curve as Address,
    creator: value.creator as Address,
    configId,
    configHash: value.configHash as Hex,
    txHash: value.txHash as Hex,
    blockNumber,
    ...(typeof value.createdAt === 'number' ? { createdAt: value.createdAt } : {}),
    ...(usefulName(value.name) ? { name: value.name.trim() } : {}),
    ...(typeof value.symbol === 'string' && value.symbol.trim() ? { symbol: value.symbol.trim() } : {}),
    ...(typeof value.decimals === 'number' && Number.isInteger(value.decimals)
      ? { decimals: value.decimals }
      : {}),
    ...(totalSupply !== undefined ? { totalSupply } : {}),
    ...(typeof value.metadataURI === 'string' && value.metadataURI
      ? { metadataURI: value.metadataURI }
      : {}),
  }
}

export function readLaunchHistory(wallet: Address): LaunchRecord[] {
  try {
    const raw = localStorage.getItem(launchHistoryKey(wallet))
    if (!raw) return []
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    return value.flatMap((entry) => {
      const record = decodeRecord(entry)
      return record && eq(record.wallet, wallet) ? [record] : []
    })
  } catch {
    return []
  }
}

export function mergeLaunchRecords(records: LaunchRecord[]) {
  const unique = new Map<string, LaunchRecord>()
  for (const record of records) {
    const key = record.wallet.toLowerCase() + ':' + record.token.toLowerCase()
    const previous = unique.get(key)
    if (!previous) {
      unique.set(key, record)
      continue
    }
    unique.set(key, {
      ...previous,
      ...record,
      name: usefulName(previous.name) ? previous.name : usefulName(record.name) ? record.name.trim() : undefined,
      symbol: previous.symbol?.trim() || record.symbol?.trim() || undefined,
      decimals: previous.decimals ?? record.decimals,
      totalSupply: previous.totalSupply ?? record.totalSupply,
      metadataURI: previous.metadataURI || record.metadataURI,
      createdAt: previous.createdAt || record.createdAt,
      blockNumber: record.blockNumber > previous.blockNumber ? record.blockNumber : previous.blockNumber,
    })
  }
  return [...unique.values()].sort((a, b) =>
    a.blockNumber === b.blockNumber ? 0 : a.blockNumber > b.blockNumber ? -1 : 1,
  )
}

export function writeLaunchHistory(wallet: Address, records: LaunchRecord[]) {
  const existing = readLaunchHistory(wallet)
  const value = mergeLaunchRecords([...existing, ...records]).filter((record) => eq(record.wallet, wallet))
  localStorage.setItem(
    launchHistoryKey(wallet),
    JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item)),
  )
  return value
}

export function saveLaunch(record: LaunchRecord) {
  return writeLaunchHistory(record.wallet, [record])
}

export type TokenIdentity = Pick<LaunchRecord, 'name' | 'symbol' | 'decimals' | 'totalSupply'>
export type TokenIdentityReader = (token: Address, blockNumber: bigint) => Promise<TokenIdentity>

export const readTokenIdentity: TokenIdentityReader = async (token, blockNumber) => {
  const values = await Promise.allSettled([
    client.readContract({ address: token, abi: erc20Abi, functionName: 'name', blockNumber }),
    client.readContract({ address: token, abi: erc20Abi, functionName: 'symbol', blockNumber }),
    client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals', blockNumber }),
    client.readContract({ address: token, abi: erc20Abi, functionName: 'totalSupply', blockNumber }),
  ])
  const [name, symbol, decimals, totalSupply] = values
  return {
    ...(name.status === 'fulfilled' && name.value.trim()
      ? { name: name.value.trim().slice(0, 48) }
      : {}),
    ...(symbol.status === 'fulfilled' && symbol.value.trim()
      ? { symbol: symbol.value.trim().slice(0, 16) }
      : {}),
    ...(decimals.status === 'fulfilled' ? { decimals: decimals.value } : {}),
    ...(totalSupply.status === 'fulfilled' ? { totalSupply: totalSupply.value } : {}),
  }
}

export async function hydrateLaunchRecord(
  record: LaunchRecord,
  read: TokenIdentityReader = readTokenIdentity,
  pause: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
) {
  let hydrated = record
  if (
    record.name &&
    record.symbol &&
    record.decimals !== undefined &&
    record.totalSupply !== undefined
  )
    return hydrated
  let blockNumber = record.blockNumber
  if (blockNumber <= 0n) {
    try {
      blockNumber = await client.getBlockNumber()
    } catch {
      return hydrated
    }
  }
  const waits = [250, 750]
  for (let attempt = 0; attempt < 3; attempt++) {
    const identity = await read(record.token, blockNumber).catch((): TokenIdentity => ({}))
    hydrated = {
      ...hydrated,
      ...identity,
      name: identity.name || hydrated.name,
      symbol: identity.symbol || hydrated.symbol,
      decimals: identity.decimals ?? hydrated.decimals,
      totalSupply: identity.totalSupply ?? hydrated.totalSupply,
    }
    if (
      hydrated.name &&
      hydrated.symbol &&
      hydrated.decimals !== undefined &&
      hydrated.totalSupply !== undefined
    )
      return hydrated
    if (attempt < waits.length) await pause(waits[attempt])
  }
  return hydrated
}

export async function hydrateLaunchRecords(
  records: LaunchRecord[],
  read: TokenIdentityReader = readTokenIdentity,
  pause?: (milliseconds: number) => Promise<void>,
) {
  const output = [...records]
  let next = 0
  const workers = Array.from({ length: Math.min(4, records.length) }, async () => {
    while (next < records.length) {
      const index = next++
      output[index] = await hydrateLaunchRecord(records[index], read, pause).catch(() => records[index])
    }
  })
  await Promise.all(workers)
  return output
}

export async function collectLaunchPages(
  wallet: Address,
  head: bigint,
  fromBlock: bigint,
  fetchPage: (from: bigint, to: bigint) => Promise<readonly LaunchEvent[]>,
  options: {
    pageBlocks?: bigint
    maxPages?: number
    retries?: number
    retryDelayMs?: number
    onPage?: (through: bigint, records: LaunchRecord[]) => void | Promise<void>
  } = {},
) {
  const size = options.pageBlocks ?? pageSize
  const maxPages = options.maxPages ?? maxPagesPerSync
  const retries = options.retries ?? 3
  const found: LaunchRecord[] = []
  let from = fromBlock
  let scannedThrough = fromBlock - 1n
  let pages = 0

  while (from <= head && pages < maxPages) {
    const to = from + size - 1n > head ? head : from + size - 1n
    let logs: readonly LaunchEvent[] | undefined
    let lastError: unknown
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        logs = await fetchPage(from, to)
        break
      } catch (error) {
        lastError = error
        if (attempt + 1 < retries)
          await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 250))
      }
    }
    if (!logs) throw lastError ?? new Error('Unable to read launch history from GIWA Sepolia.')

    const pageRecords: LaunchRecord[] = []
    for (const log of logs) {
      const args = log.args
      if (args.protocolVersion !== 4 || !eq(args.creator, wallet)) continue
      pageRecords.push({
        chainId: 91342,
        wallet,
        token: args.token,
        curve: args.curve,
        creator: args.creator,
        configId: args.configId,
        configHash: args.configHash,
        txHash: log.transactionHash,
        blockNumber: log.blockNumber,
        metadataURI: args.metadataURI,
      })
    }
    found.push(...pageRecords)
    scannedThrough = to
    from = to + 1n
    pages++
    await options.onPage?.(to, mergeLaunchRecords(pageRecords))
  }

  return { records: mergeLaunchRecords(found), scannedThrough, pages }
}

function readCursor(wallet: Address) {
  try {
    const value = localStorage.getItem(launchHistoryCursorKey(wallet))
    return value && /^\d+$/.test(value) ? BigInt(value) : undefined
  } catch {
    return undefined
  }
}

function writeCursor(wallet: Address, block: bigint) {
  const existing = readCursor(wallet)
  localStorage.setItem(
    launchHistoryCursorKey(wallet),
    (existing && existing > block ? existing : block).toString(),
  )
}

async function syncWalletLaunches(wallet: Address, rebuild: boolean) {
  const { block } = await snapshot()
  const initialFrom =
    block > initialLookback
      ? block - initialLookback + 1n
      : giwaSepoliaAutoRouteDeployment.startBlock
  const cursor = readCursor(wallet)
  const fromBlock =
    !rebuild && cursor !== undefined && cursor <= block
      ? cursor + 1n
      : initialFrom > giwaSepoliaAutoRouteDeployment.startBlock
        ? initialFrom
        : giwaSepoliaAutoRouteDeployment.startBlock
  const fetched = await collectLaunchPages(
    wallet,
    block,
    fromBlock,
    (fromBlock, toBlock) =>
      client.getContractEvents({
        address: launch.factory,
        abi: ammoraLaunchFactoryV4Abi,
        eventName: 'LaunchCreated',
        args: { creator: wallet },
        strict: true,
        fromBlock,
        toBlock,
      }),
    {
      onPage: (through, records) => {
        if (records.length) writeLaunchHistory(wallet, records)
        writeCursor(wallet, through)
      },
    },
  )
  const stored = writeLaunchHistory(wallet, [...readLaunchHistory(wallet), ...fetched.records])
  const hydrated = await hydrateLaunchRecords(stored)
  return writeLaunchHistory(wallet, hydrated)
}

export async function discoverWalletLaunches(wallet: Address, options: { rebuild?: boolean } = {}) {
  const key = wallet.toLowerCase()
  const active = syncing.get(key)
  if (active) return active
  const task = syncWalletLaunches(wallet, options.rebuild === true)
  syncing.set(key, task)
  try {
    return await task
  } finally {
    if (syncing.get(key) === task) syncing.delete(key)
  }
}

export async function recoverLaunchTransaction(wallet: Address, hash: Hex) {
  const receipt = await client.waitForTransactionReceipt({
    hash,
    confirmations: 1,
    pollingInterval: 2200,
    timeout: 90000,
  })
  if (receipt.status !== 'success') throw new Error('The transaction was reverted.')
  const [block, transaction] = await Promise.all([
    client.getBlock({ blockNumber: receipt.blockNumber }),
    client.getTransaction({ hash }),
  ])
  if (!eq(receipt.transactionHash, hash) || !eq(receipt.blockHash, block.hash))
    throw new Error('The receipt is not canonical. Check the transaction again later.')
  if (!eq(transaction.from, wallet))
    throw new Error('The LaunchCreated event belongs to a different wallet.')

  let createdLaunch: ReturnType<typeof parseAmmoraV4LaunchCreatedReceipt> | undefined
  try {
    createdLaunch = parseAmmoraV4LaunchCreatedReceipt(receipt, launch.factory)
  } catch {
    createdLaunch = undefined
  }
  if (createdLaunch) {
    if (
      !eq(createdLaunch.creator, wallet) ||
      createdLaunch.receiptBlockNumber !== receipt.blockNumber ||
      createdLaunch.protocolVersion !== 4
    )
      throw new Error('The LaunchCreated event does not match this wallet or block.')
    const launchRecord: LaunchRecord = {
      chainId: 91342,
      wallet,
      token: createdLaunch.token,
      curve: createdLaunch.curve,
      creator: createdLaunch.creator,
      configId: createdLaunch.configId,
      configHash: createdLaunch.configHash,
      txHash: receipt.transactionHash,
      blockNumber: receipt.blockNumber,
      createdAt: Number(block.timestamp) * 1000,
      metadataURI: createdLaunch.metadataURI,
    }
    let records = mergeLaunchRecords([...readLaunchHistory(wallet), launchRecord])
    try {
      records = saveLaunch(launchRecord)
    } catch {
      // The verified receipt remains usable even if browser storage is unavailable.
    }
    return { kind: 'launch' as const, record: records }
  }
  try {
    const created = parseAmmoraV4ConfigCreatedReceipt(receipt, launch.configRegistry)
    return { kind: 'config' as const, pin: { id: created.configId, hash: created.configHash }, record: null }
  } catch {
    throw new Error('No Ammora Config or LaunchCreated event was found in this receipt.')
  }
}
