import { useCallback, useEffect, useRef, useState } from 'react'
import type { AmmoraV4ConfigSnapshot as Entry } from '@ammora-protocol/sdk'
import type { Address, Hex } from 'viem'
import { message, pins, pinOf, requireThat, preferredConfig, eq, short } from './core'
import { loadConfigs, network, supportedProposals, configAt, snapshot } from './catalog'
import {
  applyMarketBalanceSnapshot,
  beginMarketBalanceRefresh,
  marketBalanceKey,
  readVerifiedBalances,
  shouldUseBalanceSnapshot,
  type BalanceReadScope,
  type MarketBalanceRecord,
  type VerifiedBalances,
} from './markets'
import { connection, injected, switchNetwork } from './wallet'
import {
  prepare,
  submit,
  reconcile,
  ReceiptFailure,
  continueAfterApproval,
  validateApprovalContinuation,
  type Plan,
  type Intent,
  type Result,
} from './plans'
import {
  discoverWalletLaunches,
  hydrateLaunchRecord,
  mergeLaunchRecords,
  readLaunchHistory,
  recoverLaunchTransaction,
  saveLaunch,
  type LaunchRecord,
} from './launchHistory'

type Dialog =
  | 'wallet'
  | 'rules'
  | 'wrap'
  | 'guide'
  | 'busy'
  | 'review'
  | 'done'
  | 'problem'
  | 'recovery'
  | null
type Account = { account: Address; chain: number }
type PendingConfirmation = {
  hash: Hex
  action: Plan['action']
  checking: boolean
  error?: string
  terminal?: boolean
}
type ApprovalContinuation = { hash: Hex; source: Plan; intent: Intent }
const allowlist: string = import.meta.env.VITE_APPROVED_CONFIGS?.trim() || ''
const localKey = 'giwa-pump.v1.91342.operator'
function cached(key: string) {
  try {
    return localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* in-memory session remains available */
  }
}
type ConfigState = { entries: Entry[]; errors: string[]; pending: boolean }
type Choices = Awaited<ReturnType<typeof supportedProposals>>
type WalletBalances = Pick<VerifiedBalances, 'chainId' | 'account' | 'blockNumber'> & {
  eth: bigint
  weth: bigint
}
export function useDesk() {
  const [wallet, setWallet] = useState<Account>()
  const ready = wallet?.chain === network.id
  const [modal, setModal] = useState<Dialog>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [successToast, setSuccessToast] = useState('')
  const [pendingConfirmations, setPendingConfirmations] = useState<PendingConfirmation[]>([])
  const pendingPlans = useRef(new Map<string, Plan>())
  const pendingChecks = useRef(new Set<string>())
  const [approvalContinuations, setApprovalContinuations] = useState<ApprovalContinuation[]>([])
  const queuedContinuations = useRef(new Set<string>())
  const successToastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      if (successToastTimer.current) clearTimeout(successToastTimer.current)
    },
    [],
  )
  function showSuccessToast(text: string) {
    if (successToastTimer.current) clearTimeout(successToastTimer.current)
    setSuccessToast(text)
    successToastTimer.current = setTimeout(() => {
      setSuccessToast('')
      successToastTimer.current = undefined
    }, 3000)
  }
  const [plan, setPlan] = useState<Plan>()
  const [receipt, setReceipt] = useState<Result>()
  const receiptRef = useRef<Result | undefined>(undefined)
  receiptRef.current = receipt
  const [hash, setHash] = useState<Hex>()
  const [last, setLast] = useState(() => cached('gp.last'))
  const [balances, setBalances] = useState<WalletBalances>()
  const [marketBalances, setMarketBalances] = useState<Record<string, MarketBalanceRecord>>({})
  const [balanceRequests, setBalanceRequests] = useState(0)
  const [balanceError, setBalanceError] = useState('')
  const [lastBalanceRefreshMs, setLastBalanceRefreshMs] = useState<number>()
  const [settlement, setSettlement] = useState<{
    hash: Hex
    action: Plan['action']
    account: Address
    blockNumber: bigint
    token?: Address
    curve?: Address
    asset?: Address
  }>()
  const walletBalanceRequestId = useRef(0)
  const marketBalanceRequestIds = useRef(new Map<string, number>())
  const [local, setLocal] = useState(() => cached(localKey))
  const [configs, setConfigs] = useState<ConfigState>({ entries: [], pending: false, errors: [] })
  const [selected, setSelected] = useState<Entry>()
  const [choices, setChoices] = useState<Choices>()
  const [version, setVersion] = useState(0)
  const [retry, setRetry] = useState(0)
  const epoch = useRef(0),
    working = useRef(false)
  const [waiting, setWaiting] = useState(false)
  const [launches, setLaunches] = useState<LaunchRecord[]>([])
  const [historyPending, setHistoryPending] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const walletRef = useRef<Account | undefined>(undefined)
  walletRef.current = wallet
  const mergeWalletRecords = useCallback((account: Address, records: LaunchRecord[]) => {
    setLaunches((current) => {
      const active = walletRef.current
      if (!active || active.chain !== network.id || !eq(active.account, account)) return current
      return mergeLaunchRecords([
        ...current.filter((record) => eq(record.wallet, account)),
        ...records,
      ]).filter((record) => eq(record.wallet, account))
    })
  }, [])
  const refreshBalances = useCallback(
    async (
      scope: Omit<BalanceReadScope, 'account'> = {},
      receiptStartedAt?: number,
    ) => {
      const activeWallet = walletRef.current
      if (!activeWallet || activeWallet.chain !== network.id) return
      const requestScope = { ...scope, account: activeWallet.account }
      const walletRequestId = ++walletBalanceRequestId.current
      const token = scope.token
      const key = token
        ? marketBalanceKey(network.id, activeWallet.account, token)
        : undefined
      const requestId = key ? (marketBalanceRequestIds.current.get(key) ?? 0) + 1 : undefined
      if (key && requestId !== undefined) marketBalanceRequestIds.current.set(key, requestId)
      setBalanceRequests((count) => count + 1)
      setBalanceError('')
      if (key && token) {
        setMarketBalances((current) => ({
          ...current,
          [key]: beginMarketBalanceRefresh(current[key], activeWallet.account, token),
        }))
      }
      try {
        const fresh = await readVerifiedBalances(requestScope)
        const currentWallet = walletRef.current
        if (
          !currentWallet ||
          currentWallet.chain !== fresh.chainId ||
          !eq(currentWallet.account, fresh.account)
        )
          return
        if (walletRequestId === walletBalanceRequestId.current)
          setBalances((current) =>
            shouldUseBalanceSnapshot(current, fresh)
              ? {
                  chainId: fresh.chainId,
                  account: fresh.account,
                  blockNumber: fresh.blockNumber,
                  eth: fresh.native,
                  weth: fresh.weth,
                }
              : current,
          )
        if (
          key &&
          requestId !== undefined &&
          marketBalanceRequestIds.current.get(key) === requestId &&
          token
        ) {
          setMarketBalances((current) => ({
            ...current,
            [key]: applyMarketBalanceSnapshot(current[key], fresh),
          }))
        }
        if (receiptStartedAt !== undefined && walletRequestId === walletBalanceRequestId.current)
          setLastBalanceRefreshMs(Math.max(0, Math.round(performance.now() - receiptStartedAt)))
      } catch (error) {
        const currentWallet = walletRef.current
        if (currentWallet && currentWallet.chain === network.id && eq(currentWallet.account, activeWallet.account)) {
          if (walletRequestId === walletBalanceRequestId.current) setBalanceError(message(error))
          if (
            key &&
            requestId !== undefined &&
            token &&
            marketBalanceRequestIds.current.get(key) === requestId
          ) {
            setMarketBalances((current) => ({
              ...current,
              [key]: {
                ...current[key],
                chainId: network.id,
                account: activeWallet.account,
                token,
                blockNumber: current[key]?.blockNumber ?? 0n,
                updating: false,
                error: message(error),
              },
            }))
          }
        }
      } finally {
        setBalanceRequests((count) => Math.max(0, count - 1))
        if (
          key &&
          requestId !== undefined &&
          marketBalanceRequestIds.current.get(key) === requestId
        ) {
          setMarketBalances((current) => {
            const previous = current[key]
            return previous?.updating ? { ...current, [key]: { ...previous, updating: false } } : current
          })
        }
      }
    },
    [],
  )
  const close = useCallback(() => {
    if (working.current) return
    epoch.current++
    setModal(null)
    setPlan(undefined)
    setHash(undefined)
    setError('')
    setBusy('')
  }, [])
  function show(which: Dialog) {
    if (!working.current) {
      close()
      setModal(which)
      if (which === 'wrap') void refreshBalances()
    }
  }
  useEffect(() => {
    const provider = injected()
    if (!provider) return
    let active = true
    const change = () => {
      epoch.current++
      setWallet(undefined)
      setChoices(undefined)
      setBalances(undefined)
      if (!working.current) close()
      const current = epoch.current
      void connection(provider)
        .then((w) => {
          if (active && current === epoch.current) setWallet(w)
        })
        .catch(() => {})
    }
    provider.on?.('accountsChanged', change)
    provider.on?.('chainChanged', change)
    provider.on?.('disconnect', change)
    const current = epoch.current
    void connection(provider)
      .then((w) => {
        if (active && current === epoch.current) setWallet(w)
      })
      .catch(() => {})
    return () => {
      active = false
      for (const ev of ['accountsChanged', 'chainChanged', 'disconnect'])
        provider.removeListener?.(ev, change)
    }
  }, [close])
  useEffect(() => {
    if (!wallet || !ready) {
      setLaunches([])
      setHistoryPending(false)
      setHistoryError('')
      return
    }
    let active = true
    setLaunches(readLaunchHistory(wallet.account))
    setHistoryError('')
    setHistoryPending(true)
    discoverWalletLaunches(wallet.account)
      .then((records) => {
        if (active) mergeWalletRecords(wallet.account, records)
      })
      .catch((error) => {
        if (active) {
          mergeWalletRecords(wallet.account, readLaunchHistory(wallet.account))
          setHistoryError(message(error))
        }
      })
      .finally(() => {
        if (active) setHistoryPending(false)
      })
    return () => {
      active = false
    }
  }, [wallet, ready, mergeWalletRecords])
  const syncHistory = useCallback(
    async (rebuild = false) => {
      const account = wallet?.account
      if (!account || !ready) return
      setHistoryPending(true)
      setHistoryError('')
      try {
        const records = await discoverWalletLaunches(account, { rebuild })
        const current = walletRef.current
        if (current && current.chain === network.id && eq(current.account, account)) {
          mergeWalletRecords(account, records)
          const currentReceipt = receiptRef.current
          const recovered = currentReceipt?.confirmation === 'incomplete'
            ? records.find(
                (record) =>
                  eq(record.txHash, currentReceipt.hash) &&
                  !!currentReceipt.pin &&
                  record.configId === currentReceipt.pin.id &&
                  eq(record.configHash, currentReceipt.pin.hash),
              )
            : undefined
          if (currentReceipt?.confirmation === 'incomplete' && recovered) {
            const resolved: Result = {
              ...currentReceipt,
              title: 'Token successfully launched',
              confirmation: 'confirmed',
              token: recovered.token,
              curve: recovered.curve,
              creator: recovered.creator,
              pin: { id: recovered.configId, hash: recovered.configHash },
              name: recovered.name || short(recovered.token),
              symbol: recovered.symbol,
              metadataURI: recovered.metadataURI,
              metadataSyncing: false,
              rows: [
                ['Token', recovered.token],
                ['Curve', recovered.curve],
                ['Creator', recovered.creator],
                ['Status', 'Verified LaunchCreated event synchronized from GIWA Sepolia.'],
              ],
            }
            receiptRef.current = resolved
            setReceipt(resolved)
          }
        }
      } catch (error) {
        const current = walletRef.current
        if (current && eq(current.account, account)) {
          mergeWalletRecords(account, readLaunchHistory(account))
          setHistoryError(message(error))
        }
      } finally {
        const current = walletRef.current
        if (current && eq(current.account, account)) setHistoryPending(false)
      }
    },
    [wallet, ready, mergeWalletRecords],
  )
  async function connect() {
    const fromSettings = modal === 'rules'
    const provider = injected()
    if (!provider) {
      show('wallet')
      return
    }
    const current = ++epoch.current
    setError('')
    setBusy('Check your wallet')
    setModal('wallet')
    try {
      const w = wallet && !ready ? await switchNetwork(provider) : await connection(provider, true)
      if (current !== epoch.current) return
      setWallet(w)
      setChoices(undefined)
      if (w.chain === network.id) {
        close()
        if (fromSettings) setModal('rules')
      } else {
        setModal('wallet')
        setError('Switch to GIWA Sepolia to preview transactions.')
      }
    } catch (e) {
      setModal('wallet')
      setError(message(e))
    } finally {
      setBusy('')
    }
  }
  function disconnect() {
    epoch.current++
    setWallet(undefined)
    setChoices(undefined)
    setBalances(undefined)
    close()
  }
  useEffect(() => {
    if (!ready || !wallet) {
      setBalances(undefined)
      setBalanceError('')
      setSettlement(undefined)
      return
    }
    void refreshBalances()
  }, [wallet, ready, refreshBalances])
  useEffect(() => {
    let live = true
    const raw = allowlist || local
    if (!raw) {
      setConfigs({ entries: [], errors: [], pending: false })
      setSelected(undefined)
      return
    }
    setConfigs({ entries: [], errors: [], pending: true })
    setSelected(undefined)
    Promise.resolve()
      .then(() => loadConfigs(pins(raw)))
      .then((r) => {
        if (!live) return
        setConfigs({ ...r, pending: false })
        setSelected(allowlist ? preferredConfig(r.entries) : r.entries[0])
      })
      .catch((e) => {
        if (live) setConfigs({ entries: [], errors: [message(e)], pending: false })
      })
    return () => {
      live = false
    }
  }, [local, retry])
  function remember(key: string) {
    save(localKey, key)
    setLocal(key)
    setRetry((v) => v + 1)
  }
  async function importOwn(raw: string) {
    if (!wallet || !ready || allowlist) return
    const current = ++epoch.current
    setError('')
    setBusy('Checking owner and fee policy…')
    try {
      const list = pins(raw)
      requireThat(list.length === 1, 'Enter one Config ID and hash.')
      const entry = await configAt(list[0], (await snapshot()).block)
      requireThat(
        eq(entry.identity.owner, wallet.account),
        'Only the on-chain owner can import a local preset.',
      )
      if (epoch.current === current) {
        remember(pinOf(entry))
        setSelected(entry)
        close()
      }
    } catch (e) {
      if (current === epoch.current) setError(message(e))
    } finally {
      if (current === epoch.current) setBusy('')
    }
  }
  async function probe() {
    if (!wallet || !ready || allowlist) return
    const current = ++epoch.current
    setChoices(undefined)
    setBusy('Checking fee presets on GIWA…')
    setError('')
    try {
      const list = await supportedProposals(wallet.account)
      if (current === epoch.current) setChoices(list)
    } catch (e) {
      if (current === epoch.current) setError(message(e))
    } finally {
      if (current === epoch.current) setBusy('')
    }
  }
  async function review(intent: Intent, sourceApproval?: Plan) {
    const activeWallet = walletRef.current
    if (
      !activeWallet ||
      activeWallet.chain !== network.id ||
      (sourceApproval && !eq(activeWallet.account, sourceApproval.account))
    ) {
      if (sourceApproval) {
        setError('Wallet or network changed after approval. Automatic trade preparation stopped.')
        setModal('problem')
      } else {
        show('wallet')
      }
      return
    }
    const current = ++epoch.current
    setError('')
    setHash(undefined)
    setPlan(undefined)
    setModal('busy')
    setBusy(
      intent.kind === 'trade'
        ? `Preparing ${intent.trade.side === 'buy' ? 'Buy' : 'Sell'}...`
        : 'Verifying contracts and simulating…',
    )
    try {
      if (intent.kind === 'register')
        requireThat(
          !allowlist && choices?.available.some((p) => p.bps === intent.bps),
          'Check supported presets first.',
        )
      if (intent.kind === 'launch') {
        const key = intent.pin.id + ':' + intent.pin.hash.toLowerCase()
        requireThat(
          selected &&
            pinOf(selected) === key &&
            pins(allowlist || local).some((p) => p.id === intent.pin.id && eq(p.hash, intent.pin.hash)),
          'Choose an approved launch preset first.',
        )
      }
      const next = await prepare(activeWallet.account, intent)
      if (current === epoch.current) {
        const latestWallet = walletRef.current
        requireThat(
          latestWallet &&
            latestWallet.chain === network.id &&
            eq(latestWallet.account, activeWallet.account),
          'Wallet or network changed while preparing this trade.',
        )
        if (sourceApproval) validateApprovalContinuation(sourceApproval, next)
        setPlan(next)
        setModal('review')
      }
    } catch (e) {
      if (current === epoch.current) {
        setModal('problem')
        setError(message(e))
      }
    } finally {
      if (current === epoch.current) setBusy('')
    }
  }
  function scheduleApprovalContinuation(source: Plan, hash: Hex, minimumBlock?: bigint) {
    const intent = continueAfterApproval(source, minimumBlock)
    if (!intent) return
    const key = hash.toLowerCase()
    if (queuedContinuations.current.has(key)) return
    queuedContinuations.current.add(key)
    setApprovalContinuations((current) => [...current, { hash, source, intent }])
  }
  useEffect(() => {
    if (modal || waiting || working.current || approvalContinuations.length === 0) return
    const next = approvalContinuations[0]
    queuedContinuations.current.delete(next.hash.toLowerCase())
    setApprovalContinuations((current) =>
      current.filter((item) => item.hash.toLowerCase() !== next.hash.toLowerCase()),
    )
    void review(next.intent, next.source)
  }, [approvalContinuations, modal, waiting])
  function refreshAfterIncluded(
    submittedPlan: Plan,
    submittedAccount: Address,
    includedReceipt: import('viem').TransactionReceipt,
  ) {
    const activeWallet = walletRef.current
    if (
      !activeWallet ||
      activeWallet.chain !== network.id ||
      !eq(activeWallet.account, submittedAccount)
    )
      return
    const receivedAt = performance.now()
    setSettlement({
      hash: includedReceipt.transactionHash,
      action: submittedPlan.action,
      account: submittedAccount,
      blockNumber: includedReceipt.blockNumber,
      token: submittedPlan.token,
      curve: submittedPlan.curve,
      asset: submittedPlan.asset,
    })
    const tradeScope =
      submittedPlan.token && submittedPlan.asset && submittedPlan.curve
        ? {
            token: submittedPlan.token,
            inputAsset: submittedPlan.asset,
            spender: submittedPlan.spender ?? submittedPlan.curve,
          }
        : {}
    void refreshBalances(
      { ...tradeScope, minimumBlock: includedReceipt.blockNumber },
      receivedAt,
    )
  }
  function completeConfirmed(
    done: Result,
    submittedPlan: Plan,
    submittedAccount: Address,
    submittedHash: Hex,
    ownsPendingModal: boolean,
  ) {
    if (done.pin && !allowlist) remember(done.pin.id + ':' + done.pin.hash)
    setVersion((n) => n + 1)
    if (ownsPendingModal || !working.current) {
      receiptRef.current = done
      setReceipt(done)
    }
    if (ownsPendingModal) {
      setHash(undefined)
      setModal(null)
    }
    showSuccessToast(done.title)
    const balanceScope =
      submittedPlan.token && submittedPlan.asset && submittedPlan.curve
        ? {
            token: submittedPlan.token,
            inputAsset: submittedPlan.asset,
            spender: submittedPlan.spender ?? submittedPlan.curve,
          }
        : done.token && done.curve && submittedPlan.action === 'launch'
          ? { token: done.token, inputAsset: done.token, spender: done.curve }
          : {}
    void refreshBalances(
      { ...balanceScope, minimumBlock: done.blockNumber },
      performance.now(),
    )
    if (done.token && done.curve && done.creator && done.pin) {
      save('gp.token', done.token)
      const record: LaunchRecord = {
        chainId: network.id,
        wallet: submittedAccount,
        token: done.token,
        curve: done.curve,
        creator: done.creator,
        configId: done.pin.id,
        configHash: done.pin.hash,
        txHash: submittedHash,
        blockNumber: done.blockNumber ?? 0n,
        createdAt: done.createdAt,
        metadataURI: done.metadataURI,
      }
      let currentRecords = mergeLaunchRecords([...readLaunchHistory(submittedAccount), record])
      try {
        currentRecords = saveLaunch(record)
      } catch {
        const current = walletRef.current
        if (current && eq(current.account, submittedAccount))
          setHistoryError(
            'Launch confirmed, but local history storage is unavailable. The verified token remains visible this session.',
          )
      }
      const activeWallet = walletRef.current
      if (activeWallet && eq(activeWallet.account, submittedAccount))
        mergeWalletRecords(submittedAccount, currentRecords)
      if (submittedPlan.intent.kind === 'launch') {
        if (activeWallet && eq(activeWallet.account, submittedAccount)) setHistoryPending(true)
        const pendingReceipt: Result = {
          ...done,
          name: submittedPlan.intent.token.name.trim(),
          symbol: submittedPlan.intent.token.ticker.trim().toUpperCase(),
          metadataSyncing: true,
        }
        if (ownsPendingModal || !working.current) {
          receiptRef.current = pendingReceipt
          setReceipt(pendingReceipt)
        }
        void hydrateLaunchRecord(record)
          .then((hydrated) => {
            let updated = mergeLaunchRecords([...currentRecords, hydrated])
            try {
              updated = saveLaunch(hydrated)
            } catch {
              // Keep the confirmed record and fetched identity in memory for this session.
            }
            const currentWallet = walletRef.current
            if (currentWallet && eq(currentWallet.account, submittedAccount)) {
              mergeWalletRecords(submittedAccount, updated)
              setHistoryPending(false)
            }
            setReceipt((current) => {
              if (current && current.hash === submittedHash) {
                const resolved = {
                  ...current,
                  name: hydrated.name || short(hydrated.token),
                  symbol: hydrated.symbol,
                  metadataSyncing: false,
                }
                receiptRef.current = resolved
                return resolved
              }
              return current
            })
          })
          .catch(() => {
            const currentWallet = walletRef.current
            if (currentWallet && eq(currentWallet.account, submittedAccount)) setHistoryPending(false)
            setReceipt((current) => {
              if (current && current.hash === submittedHash) {
                const resolved = { ...current, metadataSyncing: false }
                receiptRef.current = resolved
                return resolved
              }
              return current
            })
          })
      }
    }
    if (done.confirmation === 'incomplete') void syncHistory()
  }
  async function confirm() {
    const provider = injected()
    const submittedPlan = plan
    const submittedAccount = wallet?.account
    if (
      !submittedPlan ||
      !submittedAccount ||
      !eq(submittedPlan.account, submittedAccount) ||
      working.current ||
      modal !== 'review' ||
      !provider
    )
      return
    working.current = true
    setWaiting(true)
    const current = ++epoch.current
    setModal('busy')
    setBusy('Rechecking the plan. Confirm in your wallet when ready.')
    let submitted: Hex | undefined
    try {
      submitted = await submit(provider, submittedPlan, () => current === epoch.current)
      setLast(submitted)
      save('gp.last', submitted)
      setHash(submitted)
      setBusy('Waiting for the transaction receipt…')
      const done = await reconcile(submittedPlan, submitted, (includedReceipt) => {
        setBusy('Confirming transaction…')
        refreshAfterIncluded(submittedPlan, submittedAccount, includedReceipt)
      })
      completeConfirmed(done, submittedPlan, submittedAccount, submitted, true)
      if (submittedPlan.action === 'approve' || submittedPlan.action === 'reset')
        scheduleApprovalContinuation(submittedPlan, submitted, done.blockNumber)
    } catch (e) {
      const activeWallet = walletRef.current
      if (submitted && activeWallet && eq(activeWallet.account, submittedAccount)) {
        const tradeScope =
          submittedPlan.token && submittedPlan.asset && submittedPlan.curve
            ? {
                token: submittedPlan.token,
                inputAsset: submittedPlan.asset,
                spender: submittedPlan.spender ?? submittedPlan.curve,
              }
            : {}
        void refreshBalances(tradeScope)
      }
      if (submitted && e instanceof ReceiptFailure && e.kind === 'pending') {
        const key = submitted.toLowerCase()
        pendingPlans.current.set(key, submittedPlan)
        setPendingConfirmations((current) => [
          ...current.filter((item) => item.hash.toLowerCase() !== key),
          { hash: submitted!, action: submittedPlan.action, checking: false },
        ])
        setError('')
        setHash(undefined)
        setModal(null)
      } else {
        setError(message(e))
        setModal('problem')
      }
    } finally {
      working.current = false
      setWaiting(false)
      setBusy('')
      setPlan(undefined)
    }
  }
  async function checkPending(raw: Hex) {
    const key = raw.toLowerCase()
    const pendingPlan = pendingPlans.current.get(key)
    if (!pendingPlan || pendingChecks.current.has(key)) return
    pendingChecks.current.add(key)
    setPendingConfirmations((current) =>
      current.map((item) =>
        item.hash.toLowerCase() === key ? { ...item, checking: true, error: undefined } : item,
      ),
    )
    try {
      const done = await reconcile(pendingPlan, raw, (includedReceipt) =>
        refreshAfterIncluded(pendingPlan, pendingPlan.account, includedReceipt),
      )
      pendingPlans.current.delete(key)
      setPendingConfirmations((current) => current.filter((item) => item.hash.toLowerCase() !== key))
      completeConfirmed(done, pendingPlan, pendingPlan.account, raw, false)
      if (pendingPlan.action === 'approve' || pendingPlan.action === 'reset')
        scheduleApprovalContinuation(pendingPlan, raw, done.blockNumber)
    } catch (error) {
      const terminal =
        error instanceof ReceiptFailure &&
        (error.kind === 'reverted' || error.kind === 'replaced' || error.kind === 'cancelled')
      if (terminal) pendingPlans.current.delete(key)
      setPendingConfirmations((current) =>
        current.map((item) =>
          item.hash.toLowerCase() === key
            ? {
                ...item,
                checking: false,
                terminal,
                error: error instanceof ReceiptFailure && error.kind === 'pending' ? undefined : message(error),
              }
            : item,
        ),
      )
    } finally {
      pendingChecks.current.delete(key)
      setPendingConfirmations((current) =>
        current.map((item) =>
          item.hash.toLowerCase() === key ? { ...item, checking: false } : item,
        ),
      )
    }
  }
  async function recover(raw: Hex) {
    if (!wallet || !ready) {
      show('wallet')
      throw new Error('Connect a wallet on GIWA Sepolia first.')
    }
    const recoveryWallet = wallet.account
    setBusy('Checking transaction receipt…')
    setError('')
    try {
      const result = await recoverLaunchTransaction(recoveryWallet, raw)
      if (result.kind === 'launch') {
        setError('')
        setLast(raw)
        save('gp.last', raw)
        setVersion((v) => v + 1)
        const recovered = result.record.find((r) => r.txHash.toLowerCase() === raw.toLowerCase())
        if (!recovered) throw new Error('The confirmed launch record could not be recovered.')
        const activeWallet = walletRef.current
        if (activeWallet && eq(activeWallet.account, recoveryWallet)) {
          mergeWalletRecords(recoveryWallet, result.record)
          setHistoryPending(true)
        }
        setModal('done')
        const recoveredReceipt: Result = {
          title: 'Token successfully launched',
          hash: raw,
          token: recovered.token,
          curve: recovered.curve,
          creator: recovered.creator,
          pin: { id: recovered.configId, hash: recovered.configHash },
          name: recovered.name || short(recovered.token),
          symbol: recovered.symbol,
          metadataURI: recovered.metadataURI,
          metadataSyncing: !recovered.name || !recovered.symbol,
          rows: [['Status', 'Confirmed LaunchCreated event indexed locally']],
        }
        receiptRef.current = recoveredReceipt
        setReceipt(recoveredReceipt)
        void hydrateLaunchRecord(recovered)
          .then((hydrated) => {
            let updated = mergeLaunchRecords([...result.record, hydrated])
            try {
              updated = saveLaunch(hydrated)
            } catch {
              // Preserve the verified history in memory.
            }
            const currentWallet = walletRef.current
            if (currentWallet && eq(currentWallet.account, recoveryWallet)) {
              mergeWalletRecords(recoveryWallet, updated)
              setHistoryPending(false)
            }
            setReceipt((current) => {
              if (current && current.hash === raw) {
                const resolved = {
                  ...current,
                  name: hydrated.name || short(hydrated.token),
                  symbol: hydrated.symbol,
                  metadataSyncing: false,
                }
                receiptRef.current = resolved
                return resolved
              }
              return current
            })
          })
          .catch(() => {
            const currentWallet = walletRef.current
            if (currentWallet && eq(currentWallet.account, recoveryWallet)) setHistoryPending(false)
          })
      } else {
        remember(result.pin.id + ':' + result.pin.hash)
        setReceipt({
          title: 'Config recovered',
          hash: raw,
          pin: result.pin,
          rows: [['Status', 'Receipt contains Config registration only. No token was created.']],
        })
        setModal('done')
      }
    } catch (e) {
      setModal('problem')
      setError(message(e))
    } finally {
      setBusy('')
    }
  }
  const walletLaunches = wallet && ready
    ? launches.filter((record) => eq(record.wallet, wallet.account))
    : []
  const walletBalances =
    wallet && balances && balances.chainId === network.id && eq(balances.account, wallet.account)
      ? balances
      : undefined
  return {
    wallet,
    ready,
    modal,
    busy,
    successToast,
    pendingConfirmations,
    error,
    balances: walletBalances,
    marketBalances,
    balanceUpdating: balanceRequests > 0,
    balanceError,
    lastBalanceRefreshMs,
    settlement,
    receipt,
    last,
    plan,
    waiting,
    hash,
    choices,
    version,
    configs,
    selected,
    locked: Boolean(allowlist),
    hasLocal: !!local,
    launches: walletLaunches,
    historyPending,
    historyError,
    recentToken: cached('gp.token'),
    show,
    close,
    connect,
    disconnect,
    review,
    confirm,
    checkPending,
    probe,
    importOwn,
    choose: (x: Entry) => {
      setSelected(x)
      close()
    },
    retry: () => setRetry((i) => i + 1),
    recover,
    syncHistory,
    refreshBalances,
  }
}
export type Desk = ReturnType<typeof useDesk>
