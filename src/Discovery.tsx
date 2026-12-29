import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Coins, RefreshCw, Search } from 'lucide-react'
import { CopyText, Ext } from './Dialogs'
import { TokenImage } from './TokenImage'
import { explorer } from './catalog'
import { recent } from './markets'
import { short, message } from './core'
import type { Desk } from './useDesk'

type Recent = Awaited<ReturnType<typeof recent>>

function useTokenPagination(container: RefObject<HTMLElement | null>, itemCount: number) {
  const [pageSize, setPageSize] = useState(3)
  const [page, setPage] = useState(0)
  useLayoutEffect(() => {
    const root = container.current
    if (!root) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (window.matchMedia('(max-width: 790px)').matches) {
          setPageSize(Math.max(itemCount, 1))
          return
        }
        const grid = root.querySelector<HTMLElement>('.token-grid')
        const card = grid?.querySelector<HTMLElement>('.token-card')
        if (!grid || !card) return
        const columns = Math.max(
          1,
          getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length,
        )
        const children = [...root.children] as HTMLElement[]
        const gap = Number.parseFloat(getComputedStyle(root).rowGap) || 0
        const fixedHeight =
          children
            .filter((child) => child !== grid)
            .reduce((height, child) => height + child.getBoundingClientRect().height, 0) +
          Math.max(0, children.length - 1) * gap
        const available = Math.max(0, root.clientHeight - fixedHeight)
        const cardHeight = card.getBoundingClientRect().height
        const gridGap = Number.parseFloat(getComputedStyle(grid).rowGap) || 0
        const rows = cardHeight > 0 ? Math.max(1, Math.floor((available + gridGap) / (cardHeight + gridGap))) : 1
        setPageSize(columns * rows)
      })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    const grid = root.querySelector('.token-grid')
    if (grid) observer.observe(grid)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [container, itemCount])
  const pageCount = Math.max(1, Math.ceil(itemCount / pageSize))
  useEffect(() => {
    setPage((current) => Math.min(current, pageCount - 1))
  }, [pageCount])
  return {
    page,
    pageSize,
    pageCount,
    setPage,
    start: page * pageSize,
    end: (page + 1) * pageSize,
  }
}

function Pagination({
  page,
  pageCount,
  setPage,
}: {
  page: number
  pageCount: number
  setPage: (page: number) => void
}) {
  if (pageCount <= 1) return null
  return (
    <nav className="pagination" aria-label="Token pages">
      <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>
        Previous
      </button>
      {Array.from({ length: pageCount }, (_, index) => (
        <button
          type="button"
          key={index}
          aria-current={page === index ? 'page' : undefined}
          aria-label={`Page ${index + 1}`}
          onClick={() => setPage(index)}
        >
          {index + 1}
        </button>
      ))}
      <button
        type="button"
        disabled={page + 1 === pageCount}
        onClick={() => setPage(page + 1)}
      >
        Next
      </button>
    </nav>
  )
}

export function Explore({ d, openMarket }: { d: Desk; openMarket: (address: string) => void }) {
  const container = useRef<HTMLElement>(null)
  const [items, setItems] = useState<Recent>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<'newest' | 'name'>('newest')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    recent(d.launches)
      .then((r) => live && setItems(r))
      .catch((e) => live && setError(message(e)))
      .finally(() => live && setLoading(false))
    return () => { live = false }
  }, [reload, d.version, d.launches])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const r = items.filter((x) =>
      !q ||
      x.name.toLowerCase().includes(q) ||
      x.symbol.toLowerCase().includes(q) ||
      x.token.toLowerCase().includes(q) ||
      x.curve.toLowerCase().includes(q),
    )
    return sort === 'name' ? r.sort((a, b) => a.name.localeCompare(b.name)) : r
  }, [items, query, sort])
  const pagination = useTokenPagination(container, filtered.length)
  useEffect(() => pagination.setPage(0), [query, sort, pagination.setPage])
  useEffect(() => pagination.setPage(0), [items.length, pagination.setPage])
  return (
    <section className="discovery" ref={container}>
      <div className="discovery-tools panel">
        <label>
          Search tokens
          <div className="affix">
            <Search />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, ticker or address" />
          </div>
        </label>
        <label>
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as 'newest' | 'name')}>
            <option value="newest">Newest</option>
            <option value="name">Name</option>
          </select>
        </label>
        <button className="minor" disabled={loading} onClick={() => setReload((v) => v + 1)}>
          <RefreshCw className={loading ? 'spin' : ''} /> Refresh
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {loading ? (
        <div className="token-grid" aria-label="Loading tokens">
          {[0, 1, 2, 3].map((n) => <div className="token-card skeleton" key={n} />)}
        </div>
      ) : filtered.length ? (
        <div className="token-grid">
          {filtered.slice(pagination.start, pagination.end).map((x) => (
            <article className="token-card" key={x.token}>
              <div className="token-head">
                <TokenImage metadataURI={x.metadataURI} alt={`${x.name} image`} />
                <div>
                  <h3>{x.name}</h3>
                  <b>${x.symbol}</b>
                </div>
              </div>
              <dl className="token-meta">
                <div><dt>Creator</dt><dd>{short(x.creator)}</dd></div>
                <div><dt>Contract</dt><dd>{short(x.token)}</dd></div>
              </dl>
              <div className="split">
                <CopyText value={x.token} />
                <button className="primary" onClick={() => openMarket(x.token)}>Trade</button>
              </div>
              <Ext href={explorer + '/address/' + x.token}>View explorer</Ext>
            </article>
          ))}
        </div>
      ) : (
        <div className="panel empty-state">
          <Coins />
          <h2>No verified launches found</h2>
          <p>No Ammora V4 LaunchCreated events match this search in the checked confirmed range.</p>
        </div>
      )}
      <Pagination {...pagination} />
    </section>
  )
}

export function MyTokens({ d, openMarket }: { d: Desk; openMarket: (address: string) => void }) {
  const container = useRef<HTMLElement>(null)
  const items = d.launches
  const pagination = useTokenPagination(container, items.length)
  useEffect(() => pagination.setPage(0), [items.length, pagination.setPage])
  useEffect(() => {
    if (d.wallet && d.ready) void d.syncHistory()
  }, [d.wallet, d.ready, d.syncHistory])
  if (!d.ready || !d.wallet) {
    return (
      <div className="panel empty-state">
        <h2>Connect to see your tokens</h2>
        <p>My Tokens is wallet-specific and will verify creator events on GIWA Sepolia.</p>
        <button className="primary" onClick={d.connect}>Connect wallet</button>
      </div>
    )
  }
  return (
    <section className="discovery" ref={container}>
      <div className="split my-token-head">
        <h2>Wallet launches</h2>
        <button className="minor" disabled={d.historyPending} onClick={() => void d.syncHistory(true)}>
          <RefreshCw className={d.historyPending ? 'spin' : ''} /> Rebuild history
        </button>
      </div>
      {d.historyError && <p className="error" role="alert">{d.historyError}</p>}
      {items.length ? (
        <div className="token-grid">
          {items.slice(pagination.start, pagination.end).map((x) => (
            <article className="token-card" key={x.token}>
              <div className="token-head">
                <TokenImage metadataURI={x.metadataURI} alt={`${x.name || 'Token'} image`} />
                <div>
                  <h3>{x.name || short(x.token)}</h3>
                  <b>
                    {x.symbol ? '$' + x.symbol : d.historyPending ? (
                      <span className="metadata-skeleton" role="status" aria-label="Loading token ticker" />
                    ) : (
                      'Ticker unavailable'
                    )}
                  </b>
                </div>
              </div>
              <dl className="token-meta">
                <div><dt>Token</dt><dd>{x.token}</dd></div>
                <div><dt>Curve</dt><dd>{x.curve}</dd></div>
                <div><dt>Creation tx</dt><dd>{short(x.txHash)}</dd></div>
              </dl>
              <div className="split">
                <CopyText value={x.token} />
                <button className="primary" onClick={() => openMarket(x.token)}>Open trade</button>
              </div>
              <Ext href={explorer + '/tx/' + x.txHash}>View creation transaction</Ext>
            </article>
          ))}
        </div>
      ) : (
        <div className="panel empty-state">
          {d.historyPending ? (
            <>
              <h2>Syncing wallet launches</h2>
              <p>Checking verified GIWA Sepolia launch events.</p>
            </>
          ) : (
            <>
              <h2>No confirmed launches saved</h2>
              <p>Wallet launch history syncs automatically. You can also rebuild it for recovery.</p>
              <button className="minor" onClick={() => void d.syncHistory(true)}>Rebuild history</button>
            </>
          )}
        </div>
      )}
      <Pagination {...pagination} />
    </section>
  )
}
