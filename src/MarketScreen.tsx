import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChartNoAxesCombined, Coins, GraduationCap, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import {
  market,
  marketBalanceKey,
  allowance,
  preset,
  PoolVerificationError,
  previewQuote,
  quote,
  recent,
  type Market,
  type Side,
  type Trade,
  type Quote,
} from './markets'
import { address, eq, message, percentage, progress, short, tokenAmount, units } from './core'
import { explorer, weth } from './catalog'
import { Ext, Rows, WalletButton } from './Dialogs'
import { TokenImage } from './TokenImage'
import type { Desk } from './useDesk'
import type { Address } from 'viem'

function Ticket({
  d,
  m,
  change,
  update,
}: {
  d: Desk
  m: Market
  change: () => void
  update: (m: Market) => void
}) {
  const [side, sideTo] = useState<Side>('buy')
  const [amount, input] = useState(''),
    [slip, setSlip] = useState(100)
  const [selectedPercentage, setSelectedPercentage] = useState<number>()
  const [error, warn] = useState(''),
    [busy, loading] = useState(false)
  const [result, show] = useState<{
    out: Quote
    t: Trade
    block: bigint
    hash: string
    balance?: bigint
    account?: Address
    approvalAsset: Address
    spender: Address
    permitted?: bigint
  }>()
  const [poolLimit, setPoolLimit] = useState<{ amount: bigint; hash: string; balance?: bigint }>()
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    if (!result && !poolLimit) return
    const timer = window.setTimeout(() => setExpired(true), 30_000)
    return () => window.clearTimeout(timer)
  }, [result, poolLimit])
  const requestId = useRef(0)
  const sell = side === 'sell'
  const marketBalance = d.wallet
    ? d.marketBalances[marketBalanceKey(d.wallet.chain, d.wallet.account, m.state.baseToken)]
    : undefined
  const spendableBalance = sell ? marketBalance?.value : d.balances?.weth
  const spendableDecimals = sell ? m.decimals : 18
  const maxBuyScope = [
    m.curve,
    m.state.baseToken,
    m.snap.block,
    d.wallet?.chain,
    d.wallet?.account.toLowerCase(),
    d.balances?.account.toLowerCase(),
    d.balances?.blockNumber,
    d.balances?.weth,
  ].join(':')
  const [verifiedMaxBuy, setVerifiedMaxBuy] = useState<{ scope: string; amount: bigint }>()
  const maxBuyAmount = verifiedMaxBuy?.scope === maxBuyScope ? verifiedMaxBuy.amount : undefined
  useEffect(() => {
    let active = true
    const balance = d.balances?.weth
    setVerifiedMaxBuy(undefined)
    if (m.state.status !== 1 || !d.ready || !d.wallet || balance === undefined) return
    if (balance === 0n) {
      setVerifiedMaxBuy({ scope: maxBuyScope, amount: 0n })
      return
    }
    void quote(m, {
      curve: m.curve,
      side: 'buy',
      amount: balance,
      slippage: 0,
      minBlock: m.snap.block,
    })
      .then((out) => {
        if (active)
          setVerifiedMaxBuy({
            scope: maxBuyScope,
            amount: preset(balance, 100, out.q.amountIn),
          })
      })
      .catch(() => {
        if (active) setVerifiedMaxBuy(undefined)
      })
    return () => {
      active = false
    }
  }, [m, maxBuyScope, d.ready, d.wallet?.account, d.balances?.weth])
  const percentageBalance = sell || m.pool ? spendableBalance : maxBuyAmount
  useEffect(() => {
    if (d.ready && d.wallet)
      void d.refreshBalances({
        token: m.state.baseToken,
        inputAsset: sell ? m.state.baseToken : weth,
        spender: m.pool?.address ?? m.curve,
      })
  }, [m.state.baseToken, m.curve, sell, d.wallet?.account, d.ready, d.refreshBalances])
  useEffect(() => {
    if (
      d.settlement?.curve &&
      eq(d.settlement.curve, m.curve) &&
      ['swap', 'approve', 'reset'].includes(d.settlement.action)
    ) {
      clear()
    }
  }, [d.settlement?.hash, d.settlement?.action, d.settlement?.curve, m.curve])
  useLayoutEffect(() => {
    setSelectedPercentage(undefined)
    input('')
    clear()
    return () => {
      requestId.current++
    }
  }, [m.state.baseToken])
  function clear() {
    requestId.current++
    loading(false)
    setExpired(false)
    show(undefined)
    setPoolLimit(undefined)
    warn('')
  }
  async function request(rawAmount?: bigint) {
    clear()
    const id = requestId.current
    try {
      loading(true)
      const t = {
        curve: m.curve,
        pool: m.pool?.address,
        amount: rawAmount ?? units(amount, spendableDecimals),
        side,
        slippage: slip,
        minBlock: m.snap.block,
      }
      const next = await market(m.curve, undefined, m.snap.block)
      if (id !== requestId.current) return
      update(next)
      const preview = await previewQuote(next, t)
      if (id !== requestId.current) return
      if (preview.kind === 'limit') {
        setPoolLimit({ amount: preview.amountIn, hash: next.snap.hash, balance: spendableBalance })
        return
      }
      const approvalAsset = preview.out.tokenIn
      const spender = next.pool?.address ?? next.curve
      const account = d.ready ? d.wallet?.account : undefined
      const permitted =
        account === undefined
          ? undefined
          : await allowance(approvalAsset, account, spender, next.snap.block)
      if (id !== requestId.current) return
      show({
        out: preview.out,
        t: { ...t, minBlock: next.snap.block },
        block: next.snap.block,
        hash: next.snap.hash,
        balance: spendableBalance,
        account,
        approvalAsset,
        spender,
        permitted,
      })
    } catch (e) {
      if (id === requestId.current) warn(message(e))
    } finally {
      if (id === requestId.current) loading(false)
    }
  }
  const preview = result ?? poolLimit
  const currentInputAsset = sell ? m.state.baseToken : weth
  const currentSpender = m.pool?.address ?? m.curve
  const resultScopeChanged =
    !!result &&
    (result.t.side !== side ||
      !eq(result.t.curve, m.curve) ||
      (result.t.pool || '').toLowerCase() !== (m.pool?.address || '').toLowerCase() ||
      !d.wallet ||
      !result.account ||
      !eq(result.account, d.wallet.account) ||
      !eq(result.approvalAsset, currentInputAsset) ||
      !eq(result.spender, currentSpender))
  const stale =
    preview &&
    (expired ||
      preview.hash !== m.snap.hash ||
      preview.balance !== spendableBalance ||
      resultScopeChanged)
  const out = stale ? undefined : result?.out
  const limit = !sell && !stale ? poolLimit?.amount : undefined
  const remaining = out?.fill.kind === 'graduation-boundary' ? out.q.amountIn : undefined
  const reviewable = out && remaining === undefined
  const actionLabel =
    busy
      ? 'Getting quote...'
      : d.busy && d.modal === 'busy'
        ? d.busy
        : stale
          ? 'Refresh quote'
          : limit !== undefined
            ? 'Use max and get quote'
            : remaining !== undefined
              ? 'Use remaining amount'
              : reviewable && result && result.permitted !== undefined
                ? result.permitted === result.t.amount
                  ? `${sell ? 'Sell' : 'Buy'} ${m.symbol}`
                  : result.permitted > 0n
                    ? `Reset ${sell ? m.symbol : 'WETH'} allowance (Step 1 of 3)`
                    : `Approve ${sell ? m.symbol : 'WETH'} (Step 1 of 2)`
                : 'Get quote'

  function act() {
    if (busy) return
    if (limit !== undefined || remaining !== undefined) {
      const value = limit ?? remaining!
      input(tokenAmount(value, spendableDecimals))
      setSelectedPercentage(undefined)
      if (limit !== undefined) void request(limit)
      else clear()
    } else if (reviewable && result && d.ready) {
      d.review({ kind: 'trade', trade: result.t })
    } else {
      void request()
    }
  }
  return (
    <div className="stack trade-ticket">
      <div className="trade-header">
        <ChartNoAxesCombined className="trade-header-icon" aria-hidden="true" />
        <TokenImage className="trade-token-image" metadataURI={m.metadataURI} alt={`${m.name} image`} />
        <div className="trade-header-copy">
          <h2 className="trade-title">
            Trade <span>{m.symbol}</span>
          </h2>
          <span className="trade-token-name" title={m.name}>
            {m.pool
              ? 'Liquidity Pool'
              : m.state.status === 2
                ? 'Ready to Migrate'
                : m.state.status === 1
                  ? 'Bonding Curve'
                  : 'Inactive'}{' '}
            &middot; {m.name}
          </span>
        </div>
        <button className="link trade-change" onClick={change}>
          Change
        </button>
      </div>
      {m.state.status === 2 ? (
        d.ready ? (
          <button
            className="primary full"
            onClick={() => d.review({ kind: 'migrate', curve: m.curve, minBlock: m.snap.block })}
          >
            Preview migration
          </button>
        ) : (
          <WalletButton d={d} />
        )
      ) : !m.pool && (m.state.status !== 1 || !m.entry.enabled) ? (
        <div className="note">
          {!m.entry.enabled
            ? 'The Registry disabled this Config.'
            : 'The curve is not active. Check its graduation status.'}
        </div>
      ) : (
        <>
          <div className="toggle" role="group" aria-label="Trade side">
            {(['buy', 'sell'] as const).map((s) => (
              <button
                key={s}
                aria-pressed={s === side}
                disabled={busy}
                onClick={() => {
                  sideTo(s)
                  clear()
                  input('')
                  setSelectedPercentage(undefined)
                }}
              >
                {s === 'buy' ? 'Buy' : 'Sell'}
              </button>
            ))}
          </div>
          <label>
            You pay in {sell ? m.symbol : 'WETH'}
            <input
              inputMode="decimal"
              disabled={busy}
              placeholder="0.00"
              value={amount}
              onChange={(e) => {
                input(e.target.value)
                setSelectedPercentage(undefined)
                clear()
              }}
            />
          </label>
          <div className="amount-presets" role="group" aria-label="Set trade amount percentage">
            {[10, 25, 50, 100].map((value) => {
              const balance = percentageBalance
              const presetAmount = preset(balance, value)
              return (
                <button
                  key={value}
                  type="button"
                  aria-label={`Fill ${value}% of available ${sell ? m.symbol : 'WETH'}`}
                  aria-pressed={selectedPercentage === value}
                  disabled={busy || !d.ready || balance === undefined || balance <= 0n || presetAmount === 0n}
                  onClick={() => {
                    input(tokenAmount(presetAmount, spendableDecimals))
                    setSelectedPercentage(value)
                    if (!sell && m.pool?.mode === 0 && value === 100) void request(presetAmount)
                    else clear()
                  }}
                >
                  {value}%
                </button>
              )
            })}
          </div>
          <div className="split small">
            <div className="trade-balance-stack">
              <span className="trade-balance-values">
                WETH · {d.balances ? tokenAmount(d.balances.weth) : '—'} · {m.symbol || 'Token'} ·{' '}
                {marketBalance?.value === undefined ? '—' : tokenAmount(marketBalance.value, m.decimals)}
              </span>
              {!sell && !m.pool && (
                <small className="trade-max-buy">
                  Max buy: {maxBuyAmount === undefined ? '—' : tokenAmount(maxBuyAmount) + ' WETH'}
                </small>
              )}
            </div>
            {d.balanceUpdating || marketBalance?.updating ? (
              <span className="balance-updating" role="status">
                Updating…
              </span>
            ) : d.balanceError || marketBalance?.error ? (
              <span className="balance-updating" role="status" title={d.balanceError || marketBalance?.error}>
                {d.balances || marketBalance?.value !== undefined ? 'Last verified' : 'Unavailable'}
              </span>
            ) : (
              d.lastBalanceRefreshMs !== undefined &&
              d.settlement?.action === 'swap' &&
              d.settlement.curve &&
              eq(d.settlement.curve, m.curve) && (
                <span className="balance-updating" role="status">
                  Updated in {(d.lastBalanceRefreshMs / 1000).toFixed(1)}s
                </span>
              )
            )}
            {!sell && d.ready && (
              <button className="link" onClick={() => d.show('wrap')}>
                Wrap ETH
              </button>
            )}
          </div>
          <div className="split small">
            <strong>Slippage</strong>
            <div className="slips">
              {[50, 100, 200].map((v) => (
                <button
                  key={v}
                  disabled={busy}
                  aria-pressed={slip === v}
                  onClick={() => {
                    clear()
                    setSlip(v)
                  }}
                >
                  {percentage(v)}
                </button>
              ))}
            </div>
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {limit !== undefined && (
            <>
              <p className="note" role="status">
                This pool can accept up to <strong>{tokenAmount(limit)} WETH</strong> for this buy.
                {spendableBalance !== undefined &&
                  spendableBalance < limit &&
                  ' Choose a smaller amount within your balance.'}
              </p>
            </>
          )}
          {result && out && (
            <>
              <Rows
                rows={[
                  [
                    out.sell ? 'Receive WETH' : 'Receive ' + m.symbol,
                    tokenAmount(out.q.amountOut, out.outDecimals),
                  ],
                  ['Minimum output', tokenAmount(out.minimum, out.outDecimals) + ' ' + out.outUnit],
                  ['Expected fee', tokenAmount(out.q.fee, out.feeDecimals) + ' ' + out.feeUnit],
                  ...(out.impact === undefined
                    ? []
                    : [['Price impact', percentage(out.impact)] as [string, string]]),
                  ...(!sell && d.balances
                    ? [
                        [
                          'Fillable / wallet left',
                          tokenAmount(out.q.amountIn) +
                            ' / ' +
                            (out.q.amountIn > d.balances.weth
                              ? 'Insufficient funds'
                              : tokenAmount(d.balances.weth - out.q.amountIn) + ' WETH'),
                        ] as [string, string],
                      ]
                    : []),
                  ['Quote block', String(result.block)],
                ]}
              />
              {remaining !== undefined && (
                <p className="note">
                  Only {tokenAmount(remaining, out.inDecimals)} {out.inUnit} can fill. Reduce the order before approving.
                </p>
              )}
            </>
          )}
          {reviewable && !d.ready ? (
            <WalletButton d={d} />
          ) : (
            <button
              type="button"
              className="primary full"
              disabled={
                busy ||
                !!d.busy ||
                d.waiting ||
                (limit !== undefined && spendableBalance !== undefined && spendableBalance < limit)
              }
              onClick={act}
            >
              {actionLabel}
            </button>
          )}
        </>
      )}
    </div>
  )
}

function Status({ m, detail }: { m: Market; detail: boolean }) {
  const s = m.state,
    p = progress(s)
  return (
    <div className="stack">
      <h2>
        <GraduationCap /> {detail ? 'Migration details' : 'Graduation'}
      </h2>
      <div className="badgebox">
        <TokenImage metadataURI={m.metadataURI} alt={`${m.name} image`} />
        <div>
          <h3>{m.name}</h3>
          <b>${m.symbol}</b>
        </div>
      </div>
      <div className="split">
        <strong>{p.stage}</strong>
        <b>{p.percent}%</b>
      </div>
      <progress max="100" value={p.percent} aria-label="Graduation progress" />
      <Rows
        rows={[
          [
            p.byQuote ? 'Net reserve' : 'Price Q64',
            p.byQuote ? tokenAmount(p.value) + ' WETH' : String(p.value),
          ],
          ['Goal', p.byQuote ? tokenAmount(p.target) + ' WETH' : String(p.target)],
          m.pool
            ? ['Pool model', m.pool.mode === 0 ? 'Concentrated' : 'Compounding']
            : ['Current curve fee', percentage(s.currentFeeBps)],
          ['Config', '#' + String(s.configId)],
          ['Confirmed block', String(m.snap.block)],
        ]}
      />
      <div className="split small">
        <Ext href={explorer + '/address/' + s.baseToken}>Token · {short(s.baseToken)}</Ext>
        <Ext href={explorer + '/address/' + m.curve}>Curve · {short(m.curve)}</Ext>
      </div>
      {s.status === 3 && (
        <Ext href={explorer + '/address/' + s.canonicalPool}>
          View canonical pool · {short(s.canonicalPool)}
        </Ext>
      )}
    </div>
  )
}

export function Markets({ d, graduation, start }: { d: Desk; graduation: boolean; start: string }) {
  const [value, input] = useState(start),
    [lookup, update] = useState(start)
  const [marketData, found] = useState<Market>()
  const [list, draw] = useState<Awaited<ReturnType<typeof recent>>>([])
  const marketList = useRef<HTMLDivElement>(null)
  const [marketPage, setMarketPage] = useState(0)
  const [marketPageSize, setMarketPageSize] = useState(4)
  const [problem, warn] = useState(''),
    [loading, wait] = useState(true),
    [reload, again] = useState(0)
  const [inputError, setInputError] = useState('')
  const settlement = d.settlement
  const swapSettlement =
    (settlement?.action === 'swap' || settlement?.action === 'migrate') &&
    settlement.curve &&
    (eq(lookup, settlement.curve) || (settlement.token && eq(lookup, settlement.token)))
      ? settlement
      : undefined
  const settlementKey = swapSettlement?.hash ?? ''
  const recentVersion = d.version
  useLayoutEffect(() => {
    const listElement = marketList.current
    const stack = listElement?.parentElement
    if (!listElement || !stack) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (window.matchMedia('(max-width: 790px)').matches) {
          setMarketPageSize(Math.max(list.length, 1))
          return
        }
        const card = listElement.querySelector<HTMLElement>('button')
        const columns = Math.max(
          1,
          getComputedStyle(listElement).gridTemplateColumns.trim().split(/\s+/).length,
        )
        const children = [...stack.children] as HTMLElement[]
        const stackGap = Number.parseFloat(getComputedStyle(stack).rowGap) || 0
        const fixedHeight = children
          .filter((child) => child !== listElement && !child.classList.contains('market-pagination'))
          .reduce((height, child) => height + child.getBoundingClientRect().height, 0)
        const gapHeight = Math.max(0, children.length - 1) * stackGap
        const pager = stack.querySelector<HTMLElement>('.market-pagination')
        const pagerHeight =
          list.length > marketPageSize
            ? (pager?.getBoundingClientRect().height || 34) + (pager ? 0 : stackGap)
            : 0
        const available = Math.max(0, stack.clientHeight - fixedHeight - gapHeight - pagerHeight)
        const cardHeight = card?.getBoundingClientRect().height || 54
        const listGap = Number.parseFloat(getComputedStyle(listElement).rowGap) || 0
        const rows = Math.max(1, Math.floor((available + listGap) / (cardHeight + listGap)))
        setMarketPageSize(columns * rows)
      })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(stack)
    observer.observe(listElement)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [list.length, lookup, marketData, marketPageSize])
  const marketPageCount = Math.max(1, Math.ceil(list.length / marketPageSize))
  useEffect(() => {
    setMarketPage((current) => Math.min(current, marketPageCount - 1))
  }, [marketPageCount])
  useEffect(() => setMarketPage(0), [list.length, lookup])
  useEffect(() => {
    let active = true
    wait(true)
    warn('')
    setInputError('')
    ;(async () => {
      try {
        if (!lookup) {
          const r = await recent(d.launches)
          if (active) draw(r)
        } else {
          const known = d.launches.find((record) => eq(record.token, lookup) || eq(record.curve, lookup))
          const transactionBlock = swapSettlement?.blockNumber
          const minimumBlock =
            known && transactionBlock
              ? known.blockNumber > transactionBlock
                ? known.blockNumber
                : transactionBlock
              : (known?.blockNumber ?? transactionBlock)
          const r = await market(lookup, undefined, minimumBlock)
          if (active) found((old) => (old?.curve === r.curve && old.snap.block > r.snap.block ? old : r))
        }
      } catch (e) {
        if (active) {
          warn(message(e))
          if (e instanceof PoolVerificationError) found(undefined)
        }
      } finally {
        if (active) wait(false)
      }
    })()
    return () => {
      active = false
    }
  }, [lookup, reload, recentVersion, d.launches, settlementKey])
  useEffect(() => {
    if (!lookup || loading || marketData?.pool) return
    const timer = window.setTimeout(() => again((n) => n + 1), 15000)
    return () => window.clearTimeout(timer)
  }, [lookup, loading, marketData, reload])
  function choose(target: string) {
    try {
      if (target) address(target)
      input(target)
      found(undefined)
      update(target)
      again((r) => r + 1)
    } catch (e) {
      setInputError(message(e))
    }
  }
  const m = marketData
  return (
    <div className="grid">
      <section className="panel">
        {!m ? (
          <div className="stack">
            <h2>
              <Search /> Find a market
            </h2>
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault()
                choose(value.trim())
              }}
            >
              <label>
                Token or curve address
                <input
                  required
                  spellCheck="false"
                  placeholder="0x…"
                  value={value}
                  onChange={(e) => {
                    input(e.target.value)
                    setInputError('')
                  }}
                />
              </label>
              {inputError && (
                <p role="alert" className="error">
                  {inputError}
                </p>
              )}
              <button className="primary full" disabled={!value.trim() || loading}>
                {loading && lookup ? 'Verifying market…' : 'Open market'}
              </button>
            </form>
            {problem && (
              <p role="alert" className="error">
                {problem}
              </p>
            )}
            {d.recentToken && (
              <button className="link" onClick={() => choose(d.recentToken)}>
                Last launch · {short(d.recentToken)}
              </button>
            )}
            <div className="split">
              <h3>Recent Ammora launches</h3>
              <button
                className="icon"
                disabled={loading}
                aria-label="Refresh recent launches"
                onClick={() => choose('')}
              >
                <RefreshCw className={loading ? 'spin' : ''} />
              </button>
            </div>
            {!loading && !list.length && !problem && <p>No recent launches found. Enter a token address.</p>}
            {loading && !lookup && <p role="status">Reading GIWA Sepolia…</p>}
            <div className="marketlist" ref={marketList}>
              {list.slice(marketPage * marketPageSize, (marketPage + 1) * marketPageSize).map((x) => (
                <button key={x.token} onClick={() => choose(x.token)} disabled={loading}>
                  <Coins />
                  <span>
                    <b>{x.symbol ? '$' + x.symbol : short(x.token)}</b>
                    <small>{x.name}</small>
                  </span>
                </button>
              ))}
            </div>
            {marketPageCount > 1 && (
              <nav className="pagination market-pagination" aria-label="Recent market pages">
                <button
                  type="button"
                  disabled={marketPage === 0}
                  onClick={() => setMarketPage((page) => page - 1)}
                >
                  Previous
                </button>
                {Array.from({ length: marketPageCount }, (_, index) => (
                  <button
                    type="button"
                    key={index}
                    aria-current={marketPage === index ? 'page' : undefined}
                    aria-label={`Recent market page ${index + 1}`}
                    onClick={() => setMarketPage(index)}
                  >
                    {index + 1}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={marketPage + 1 === marketPageCount}
                  onClick={() => setMarketPage((page) => page + 1)}
                >
                  Next
                </button>
              </nav>
            )}
          </div>
        ) : graduation ? (
          <div className="stack">
            <div className="split">
              <h2>
                <GraduationCap /> Graduation
              </h2>
              <button className="link" onClick={() => choose('')}>
                Change
              </button>
            </div>
            <ol className="stages">
              {[
                ['Bonding curve', 'Users trade tokens against WETH until the threshold is reached.'],
                ['Ready to migrate', 'The final buy has settled. Migration requires its own confirmation.'],
                ['Graduated pool', 'Liquidity moves to the canonical pool. Curve trades stop.'],
              ].map(([title, text], i) => (
                <li key={title} className={m.state.status >= i + 1 ? 'reached' : ''}>
                  <b>{title}</b>
                  <p>{text}</p>
                </li>
              ))}
            </ol>
            {m.state.status === 2 &&
              (d.ready ? (
                <button
                  className="primary full"
                  onClick={() => d.review({ kind: 'migrate', curve: m.curve, minBlock: m.snap.block })}
                >
                  Preview migration
                </button>
              ) : (
                <WalletButton d={d} />
              ))}
          </div>
        ) : (
          <Ticket
            key={[m.curve, m.state.status, m.pool?.address, d.wallet?.account, d.wallet?.chain].join(':')}
            m={m}
            d={d}
            update={(next) =>
              found((existing) =>
                existing?.curve === next.curve && existing.snap.block <= next.snap.block ? next : existing,
              )
            }
            change={() => choose('')}
          />
        )}
      </section>
      <aside className="panel">
        {m ? (
          <>
            <Status m={m} detail={graduation} />
            {problem && (
              <p className="note market-refresh-note" role="status">
                Market refresh is delayed; showing the last verified state. {problem}
              </p>
            )}
            <button className="minor full" disabled={loading} onClick={() => choose(m.curve)}>
              <RefreshCw className={loading ? 'spin' : ''} />{' '}
              {loading ? 'Updating market…' : 'Refresh market'}
            </button>
          </>
        ) : (
          <div className="stack">
            <h2>
              <ShieldCheck /> {graduation ? 'How graduation works' : 'Market checks'}
            </h2>
            <div className="badgebox">
              <img src="/coin.svg" alt="" />
              <div>
                <h3>GIWA Sepolia</h3>
                <b>Ammora V4 · WETH</b>
              </div>
            </div>
            {graduation ? (
              <>
                <h3>From curve to pool</h3>
                <p>
                  Open a market to see its reserve, target and eligibility. The last purchase and pool
                  migration are separate transactions.
                </p>
              </>
            ) : (
              <>
                <h3>Check before trading</h3>
                <p>
                  Recent launches come from the shared Ammora factory. Anyone can create a token. Check the
                  address and fee recipient before trading.
                </p>
                <p>
                  Quotes use the verified market. Review any required token approval separately before the
                  trade.
                </p>
              </>
            )}
            <button className="minor full" onClick={() => d.show('guide')}>
              Testnet guide
            </button>
          </div>
        )}
      </aside>
    </div>
  )
}
