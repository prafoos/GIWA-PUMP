import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  CheckCircle2,
  CircleAlert,
  Copy,
  Fuel,
  LoaderCircle,
  Settings2,
  ShieldCheck,
  WalletCards,
  X,
} from 'lucide-react'
import { explorer, network } from './catalog'
import { eth, message, percentage, pinOf, preferred, rates, short, tokenAmount, units } from './core'
import { injected } from './wallet'
import { TokenImage } from './TokenImage'
import type { Desk } from './useDesk'
import type { Row } from './plans'
import { formatEther, isHex } from 'viem'

export function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} rel="noreferrer noopener" target="_blank">
      {children}
    </a>
  )
}
export function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className="rows">
      {rows.map(([label, value], i) => (
        <div key={label + i}>
          <dt>{label}</dt>
          <dd dir="auto">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
export function CopyText({ value, label: accessibleLabel = 'Copy' }: { value: string; label?: string }) {
  const [label, update] = useState('Copy')
  return (
    <button
      className="link"
      type="button"
      aria-label={accessibleLabel === 'Copy' ? 'Copy value' : accessibleLabel}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          update('Copied')
        } catch {
          update('Select the value to copy')
        }
        setTimeout(() => update('Copy'), 1900)
      }}
    >
      <Copy size={16} />
      {label}
    </button>
  )
}
function Rules({ d }: { d: Desk }) {
  const [text, setText] = useState('')
  return (
    <>
      <h2>
        <Settings2 /> Launch settings
      </h2>
      <p>
        GIWA PUMP targets a 1.5% owner fee on curve trades. Each approved Config fixes its own recipients and
        rates.
      </p>
      {d.configs.pending && <p>Checking the Registry…</p>}
      {d.configs.errors.map((t) => (
        <p key={t} className="error">
          {t}
        </p>
      ))}
      {d.configs.entries.length > 0 && !d.selected && (
        <p className="note">No verified 1.5% preset is available. Choose an approved alternative below.</p>
      )}
      {d.configs.entries.map((e) => {
        const r = rates(e.config),
          chosen = d.selected?.configId === e.configId
        return (
          <section key={String(e.configId)} className="option">
            <h3>
              Config #{String(e.configId)} {chosen && ' · Selected'}
            </h3>
            <Rows
              rows={[
                ['Owner fee', percentage(r.owner)],
                ['Total curve fee', percentage(r.total)],
                ['Fee recipient', e.config.partnerRecipient],
                ['Creation fee', eth(e.config.poolCreationFee)],
                ['ID and hash', pinOf(e)],
              ]}
            />
            <div className="split">
              <CopyText value={pinOf(e)} />
              <button className="minor" onClick={() => d.choose(e)}>
                {chosen ? 'Keep preset' : 'Use this preset'}
              </button>
            </div>
          </section>
        )
      })}
      {d.locked ? (
        <>
          <p>
            Launch presets are managed by the operator. Only enabled Configs matching the approved ID and hash
            are listed.
          </p>
          <button className="minor" onClick={d.retry} disabled={d.configs.pending}>
            Check again
          </button>
        </>
      ) : (
        <>
          <h3>Operator setup</h3>
          <p>
            Register once and reuse the Config. Your connected wallet will own it and receive partner fees, LP
            rights and leftover tokens.
          </p>
          {!d.ready ? (
            <WalletButton d={d} />
          ) : (
            <>
              <button className="minor full" disabled={!!d.busy} onClick={d.probe}>
                Check supported presets
              </button>
              {d.choices && (
                <>
                  {!d.choices.available.some((a) => a.bps === preferred) && (
                    <p className="note">
                      The preferred fee could not be verified. Choose from the successful simulations only.
                    </p>
                  )}
                  {d.choices.errors.map((t) => (
                    <p className="error" key={t}>
                      {t}
                    </p>
                  ))}
                  {d.choices.available.length > 0 && (
                    <p>
                      Each proposal charges 2.5% in total, including 0.5% for Ammora. Choose the owner share
                      to review registration.
                    </p>
                  )}
                  {d.choices.available.map((a) => (
                    <button
                      key={a.bps}
                      className={'choice ' + (a.bps === preferred ? 'preferred' : '')}
                      disabled={!!d.busy}
                      onClick={() => d.review({ kind: 'register', bps: a.bps })}
                    >
                      <span>
                        {percentage(a.bps)} owner {a.bps === preferred ? ' · Preferred' : ''}
                      </span>
                      <span>{percentage(rates(a.config).creator)} creator</span>
                    </button>
                  ))}
                </>
              )}
              <details>
                <summary>Use my existing Config</summary>
                <p>Enter your reviewed Config ID and hash. This choice is stored in this browser.</p>
                <input
                  aria-label="Config ID and hash"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="ID:0x…"
                />
                <button className="minor" disabled={!!d.busy || !text} onClick={() => d.importOwn(text)}>
                  Verify and select
                </button>
              </details>
            </>
          )}
          {d.hasLocal && (
            <button className="link" onClick={d.retry} disabled={d.configs.pending}>
              Refresh local Config
            </button>
          )}
        </>
      )}
    </>
  )
}
export function WalletButton({ d }: { d: Desk }) {
  return (
    <button className="primary full" onClick={d.connect} disabled={!!d.busy}>
      <WalletCards />
      {d.wallet ? 'Switch to GIWA Sepolia' : 'Connect wallet'}
    </button>
  )
}
function WalletView({ d }: { d: Desk }) {
  return (
    <>
      <h2>
        <WalletCards /> Wallet
      </h2>
      {!injected() ? (
        <>
          <p>
            No browser wallet detected. Open this page in a wallet browser or a desktop browser with an
            Ethereum wallet extension.
          </p>
          <p>
            Connect on GIWA Sepolia. You only need test ETH for gas and WETH to buy. Never paste a recovery
            phrase into this app.
          </p>
          <button className="minor full" onClick={d.connect}>
            Check again
          </button>
        </>
      ) : !d.ready ? (
        <>
          <p>
            Connect a browser wallet to prepare transactions on GIWA Sepolia (91342). Connecting does not send
            a transaction.
          </p>
          <WalletButton d={d} />
        </>
      ) : (
        <>
          <Rows
            rows={[
              [network.name, d.wallet!.account],
              ['Test ETH', d.balances ? tokenAmount(d.balances.eth) : '—'],
              ['WETH', d.balances ? tokenAmount(d.balances.weth) : '—'],
            ]}
          />
          <button className="primary full" onClick={() => d.show('wrap')}>
            Wrap ETH
          </button>
          <button className="minor full" onClick={d.disconnect}>
            Disconnect from app
          </button>
        </>
      )}
      {d.balanceUpdating && <p role="status">Updating balances…</p>}
      {d.balanceError && (
        <p className="note" role="status">
          Balance refresh is delayed. Showing the last verified values. {d.balanceError}
        </p>
      )}
      {d.last && (
        <p>
          <Ext href={explorer + '/tx/' + d.last}>Last submitted transaction · {short(d.last)}</Ext>
        </p>
      )}
      <button className="minor full" onClick={() => d.show('recovery')}>
        Recover transaction by hash
      </button>
      <p>
        <Ext href="https://faucet.giwa.io">GIWA testnet faucet</Ext>
      </p>
    </>
  )
}
function Wrap({ d }: { d: Desk }) {
  const [amt, change] = useState(''),
    [err, warn] = useState('')
  return (
    <>
      <h2>
        <Fuel /> Wrap test ETH
      </h2>
      <p>Exchange test ETH for the same amount of WETH. Leave some ETH for gas.</p>
      <label>
        <span className="split">
          ETH amount
          <small>Balance: {d.balances ? `${formatEther(d.balances.eth)} ETH` : '—'}</small>
        </span>
        <input inputMode="decimal" value={amt} placeholder="0.00" onChange={(e) => change(e.target.value)} />
      </label>
      {err && <p className="error">{err}</p>}
      <button
        className="primary full"
        onClick={() => {
          try {
            d.review({ kind: 'wrap', amount: units(amt, 18) })
          } catch (e) {
            warn(message(e))
          }
        }}
      >
        Preview wrap
      </button>
    </>
  )
}

function Review({ d }: { d: Desk }) {
  const p = d.plan!
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const seconds = Math.ceil((p.expires - now) / 1000)
  const feeRows = p.rows.filter(([label]) =>
    /fee|split|graduation|migration|inventory|pool|liquidity|recipient|permanent.*lock|^(owner|creator|protocol)(?:$| fee)|owner\s*\/\s*creator\s*\/\s*protocol/i.test(label),
  )
  const transactionRows = p.rows.filter((row) => !feeRows.includes(row))
  const leftRows = [
    ['From', p.account],
    ['To contract', p.tx.to],
    ['Native value', eth(p.tx.value)],
    ...transactionRows,
  ] as [string, string][]
  const confirmationLabel =
    p.action === 'reset'
      ? 'Confirm reset in Wallet'
      : p.action === 'approve'
        ? `Confirm ${p.intent.kind === 'trade' && p.intent.trade.side === 'sell' ? 'sell' : 'buy'} approval in Wallet`
        : p.action === 'swap' && p.intent.kind === 'trade'
          ? `Confirm ${p.intent.trade.side === 'sell' ? 'Sell' : 'Buy'} in Wallet`
          : 'Confirm in Wallet'
  const rightRows = [
    ['Estimated network fee', eth(p.gasCost)],
    ['L1 data fee', eth(p.l1)],
    ['L2 operator fee', eth(p.operatorFee)],
    ...feeRows,
  ] as [string, string][]
  return (
    <div className="review">
      <div className="review-header">
        <div className="review-heading">
          <div className="review-title-line">
            <h2 id="review-title">
              <ShieldCheck /> {p.title}
            </h2>
            {p.intent.kind === 'launch' && (
              <TokenImage
                className="review-token-image"
                image={p.intent.token.image}
                metadataURI={p.intent.token.external ? p.intent.token.uri : undefined}
                alt={p.intent.token.name}
              />
            )}
          </div>
          <div className="review-badges">
            <span className="tag">GIWA Sepolia · 91342</span>
            <span className="tag">Preview only</span>
            <span className="review-block">Block {String(p.snap.block)}</span>
          </div>
        </div>
        {!d.waiting && (
          <button className="icon review-close" type="button" aria-label="Close dialog" onClick={d.close}>
            <X />
          </button>
        )}
      </div>
      <div className="review-body">
        <div className="review-columns">
          <section aria-labelledby="review-transaction-heading">
            <h3 id="review-transaction-heading">Transaction &amp; Token Details</h3>
            <ReviewRows rows={leftRows} />
          </section>
          <section aria-labelledby="review-fees-heading">
            <h3 id="review-fees-heading">Fees &amp; Graduation</h3>
            <ReviewRows rows={rightRows} />
          </section>
        </div>
        <details className="review-disclosure calldata">
          <summary>View full transaction calldata</summary>
          <code dir="ltr">{p.tx.data}</code>
          <CopyText value={p.tx.data} label="Copy full transaction calldata" />
        </details>
      </div>
      <div className="review-footer">
        <p>
          Estimated fees may change; verify final values in your wallet. This confirms one request only.
        </p>
        <div className="review-actions">
          <button className="minor" type="button" onClick={d.close}>
            Cancel
          </button>
          {seconds > 0 ? (
            <button className="primary" type="button" onClick={d.confirm}>
              <Check /> {confirmationLabel} · {seconds}s
            </button>
          ) : (
            <button className="primary" type="button" onClick={() => d.review(p.intent)}>
              Expired · Rebuild
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function ReviewRows({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="review-rows">
      {rows.map(([label, value], i) => (
        <div key={label + i}>
          <dt>{label}</dt>
          <dd dir="auto">
            {label.toLowerCase() === 'metadata uri' ? (
              <details className="review-disclosure">
                <summary>View Metadata</summary>
                <code dir="ltr">{value}</code>
                <CopyText value={value} label="Copy full metadata URI" />
              </details>
            ) : /^0x(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(value) ? (
              <span className="review-long-value">
                <span title={value}>{short(value)}</span>
                <CopyText value={value} label={'Copy full ' + label} />
                <details className="review-disclosure">
                  <summary aria-label={'Reveal full ' + label}>Full</summary>
                  <code dir="ltr">{value}</code>
                </details>
              </span>
            ) : (
              value
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function Recovery({ d }: { d: Desk }) {
  const [hash, setHash] = useState('')
  const [error, setError] = useState('')
  return (
    <>
      <h2>Recover a transaction</h2>
      <p>
        Enter a submitted transaction hash. The app will inspect its confirmed receipt and only accept
        verified Ammora Config or LaunchCreated events.
      </p>
      <label>
        Transaction hash
        <input
          spellCheck="false"
          placeholder="0x…"
          value={hash}
          onChange={(e) => setHash(e.target.value.trim())}
        />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button
        className="primary full"
        disabled={!isHex(hash, { strict: true }) || hash.length !== 66 || !!d.busy}
        onClick={async () => {
          try {
            setError('')
            await d.recover(hash as `0x${string}`)
          } catch (e) {
            setError(message(e))
          }
        }}
      >
        Verify receipt
      </button>
    </>
  )
}

export function Dialogs({
  d,
  openMarket,
  viewMyTokens,
}: {
  d: Desk
  openMarket: (address: string) => void
  viewMyTokens: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    if (d.modal) {
      if (!dialog.open) dialog.showModal()
      dialog.scrollTop = 0
    } else if (dialog.open) dialog.close()
  }, [d.modal])
  const modal = d.modal
  return (
    <>
      {d.successToast && !modal && (
        <div className="success-toast success-toast-floating" role="status">
          {d.successToast}
        </div>
      )}
      {d.pendingConfirmations.length > 0 && (
        <div className="pending-confirmations">
          {d.pendingConfirmations.map((item) => (
            <section className="pending-confirmation" key={item.hash} aria-live="polite">
              <strong>Transaction confirmation remains unresolved.</strong>
              {item.error && (
                <p className="error" role="alert">
                  {item.error}
                </p>
              )}
              <div className="split">
                <button
                  className="minor"
                  type="button"
                  disabled={item.checking || item.terminal}
                  onClick={() => void d.checkPending(item.hash)}
                >
                  {item.checking ? 'Checking status…' : 'Check status'}
                </button>
                <Ext href={explorer + '/tx/' + item.hash}>View transaction · {short(item.hash)}</Ext>
              </div>
            </section>
          ))}
        </div>
      )}
      <dialog
        ref={ref}
        className={modal === 'review' ? 'review-dialog' : undefined}
        aria-label="Launchpad"
        aria-labelledby={modal === 'review' ? 'review-title' : undefined}
        onCancel={(e) => {
          e.preventDefault()
          d.close()
        }}
        onClick={(e) => {
          if (e.target === ref.current) d.close()
        }}
      >
        <div className={modal === 'review' ? 'inside review-inside' : 'inside'}>
          {d.successToast && modal && (
            <p className="success-toast" role="status">
              {d.successToast}
            </p>
          )}
        {!d.waiting && modal !== 'review' && (
          <button className="icon close" aria-label="Close dialog" onClick={d.close}>
            <X />
          </button>
        )}
        {modal === 'wallet' && <WalletView d={d} />}
        {modal === 'rules' && <Rules d={d} />}
        {modal === 'wrap' && <Wrap d={d} />}
        {modal === 'recovery' && <Recovery d={d} />}
        {modal === 'review' && d.plan && <Review d={d} />}
        {modal === 'guide' && (
          <>
            <h2>Testnet guide</h2>
            <h3>Launch</h3>
            <p>
              Connect your browser wallet on GIWA Sepolia. Get test ETH from the{' '}
              <Ext href="https://faucet.giwa.io">faucet</Ext>. The operator selects an approved Config or
              registers one under Launch settings. Enter a name, ticker and optional metadata. Review the fee
              and confirm in your wallet.
            </p>
            <h3>Trade</h3>
            <p>
              Choose a recent launch or enter a token or curve address. Use WETH for buys and the launched
              token for sells. Wrap ETH from the wallet menu. After approval, the app prepares a fresh trade
              preview; confirm the trade separately in your wallet.
            </p>
            <h3>Graduation</h3>
            <p>
              Check progress toward the migration target. After the final buy, migration is a separate
              transaction. Once it succeeds, find the canonical pool under Graduation.
            </p>
            <Ext href="https://docs.ammora.org/guides/launchpad">Read Ammora’s launchpad guide</Ext>
          </>
        )}
        {modal === 'busy' && (
          <h2>
            <LoaderCircle className="spin" /> {d.hash ? 'Submitted' : 'Preparing transaction'}
          </h2>
        )}
        {modal === 'problem' && (
          <h2>
            <CircleAlert /> {d.hash ? 'Check transaction' : 'Review stopped'}
          </h2>
        )}
        {modal === 'done' && d.receipt && (
          <>
            <h2>
              <CheckCircle2 /> {d.receipt.title}
            </h2>
            {d.receipt.token && (
              <div className="badgebox">
                <TokenImage
                  metadataURI={d.receipt.metadataURI}
                  alt={`${d.receipt.name || 'Token'} image`}
                />
                <div>
                  <h3>{d.receipt.name || short(d.receipt.token)}</h3>
                  <b>
                    {d.receipt.symbol
                      ? '$' + d.receipt.symbol
                      : d.receipt.metadataSyncing
                        ? 'Syncing ticker…'
                        : 'Ticker unavailable'}
                  </b>
                </div>
              </div>
            )}
            {d.receipt.metadataSyncing && (
              <p role="status">Launch confirmed. Syncing token name, ticker and metadata…</p>
            )}
            {d.receipt.confirmation === 'incomplete' && (
              <p role="status">
                The transaction succeeded, but verified launch details are still syncing. Its hash is saved.
              </p>
            )}
            <Rows rows={d.receipt.rows} />
            {d.receipt.token && <CopyText value={d.receipt.token} label="Copy token address" />}
            {d.receipt.pin && <CopyText value={d.receipt.pin.id + ':' + d.receipt.pin.hash} />}
            {d.receipt.token && (
              <div className="split">
                <button className="primary" onClick={() => openMarket(d.receipt!.token!)}>
                  Open Trade
                </button>
                <button
                  className="minor"
                  onClick={() => {
                    d.close()
                    viewMyTokens()
                  }}
                >
                  View My Tokens
                </button>
              </div>
            )}
            <button className="minor full" onClick={d.close}>
              Done
            </button>
          </>
        )}
        {d.busy && <p role="status">{d.busy}</p>}
        {d.error && (
          <p role="alert" className="error">
            {d.error}
          </p>
        )}
        {d.hash && (
          <p>
            <Ext href={explorer + '/tx/' + d.hash}>View transaction · {short(d.hash)}</Ext>
          </p>
        )}
        </div>
      </dialog>
    </>
  )
}
