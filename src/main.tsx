import { useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeftRight,
  BadgePercent,
  BookOpen,
  CircleHelp,
  CircleDollarSign,
  Coins,
  Droplets,
  Eye,
  Feather,
  GraduationCap,
  Link2,
  Network,
  Rocket,
  Settings2,
  ShieldCheck,
  Sparkles,
  Wallet,
  Compass,
  UserRound,
} from 'lucide-react'
import {
  emptyToken,
  message,
  percentage,
  preferred,
  proposal,
  rates,
  short,
  tokenAmount,
  tokenFields,
  eth,
  amountText,
  type TokenInput,
} from './core'
import { network, weth } from './catalog'
import { Dialogs, Ext } from './Dialogs'
import { TokenImage } from './TokenImage'
import { useDesk, type Desk } from './useDesk'
import { Markets } from './MarketScreen'
import { Explore, MyTokens } from './Discovery'
import './style.css'

const pages = [
  { label: 'Explore', title: 'Explore launches', lead: 'Discover verified Ammora V4 token launches on GIWA Sepolia.', Icon: Compass },
  { label: 'Create', title: 'Launch a token', lead: 'Create your own token on GIWA Sepolia.', Icon: Rocket },
  {
    label: 'Trade',
    title: 'Trade tokens',
    lead: 'Buy and sell on Ammora bonding curves.',
    Icon: ArrowLeftRight,
  },
  {
    label: 'Graduation',
    title: 'Graduation',
    lead: 'Follow a token from bonding curve to liquidity pool.',
    Icon: GraduationCap,
  },
  { label: 'My Tokens', title: 'My tokens', lead: 'Tokens created by your connected wallet.', Icon: UserRound },
]
const draft = proposal('0x0000000000000000000000000000000000000001', weth, preferred).config

function Create({ d, form, change }: { d: Desk; form: TokenInput; change: (form: TokenInput) => void }) {
  const [err, warn] = useState('')
  const patch = (fields: Partial<TokenInput>) => {
    warn('')
    change({ ...form, ...fields })
  }
  const active = d.selected?.config
  const c = active || (!d.locked && !d.hasLocal ? draft : undefined)
  function preview(e: FormEvent) {
    e.preventDefault()
    try {
      tokenFields(form)
      if (!d.selected) {
        d.show('rules')
        return
      }
      if (!d.ready) {
        d.show('wallet')
        return
      }
      d.review({ kind: 'launch', pin: { id: d.selected.configId, hash: d.selected.configHash }, token: form })
    } catch (ex) {
      warn(message(ex))
    }
  }
  const activeName = active
    ? 'Config #' + d.selected!.configId
    : d.configs.pending
      ? 'Checking…'
      : d.configs.entries.length
        ? 'Choose preset'
        : d.locked || d.hasLocal
          ? 'Check presets'
          : 'Set up'
  return (
    <div className="grid">
      <form className="panel create" onSubmit={preview}>
        <div className="split">
          <h2>
            <Feather />
            Token details
          </h2>
          <button className="icon" type="button" aria-label="How to launch" onClick={() => d.show('guide')}>
            <CircleHelp />
          </button>
        </div>
        <div className="fields">
          <label>
            Token name
            <input
              maxLength={32}
              autoComplete="off"
              required
              placeholder="e.g. Moon Cat"
              value={form.name}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </label>
          <label>
            Ticker
            <div className="affix">
              <span>$</span>
              <input
                maxLength={10}
                required
                autoComplete="off"
                placeholder="MCAT"
                value={form.ticker}
                onChange={(e) => patch({ ticker: e.target.value.toUpperCase() })}
              />
            </div>
          </label>
        </div>
        {!form.external ? (
          <>
            <label>
              <span className="split">
                Description <small>{form.description.length} / 160</small>
              </span>
              <textarea
                rows={3}
                maxLength={160}
                placeholder="What makes your token special?"
                value={form.description}
                onChange={(e) => patch({ description: e.target.value })}
              />
            </label>
            <label>
              Image URL <small>Optional</small>
              <div className="affix">
                <Link2 />
                <input
                  placeholder="https:// or ipfs://"
                  value={form.image}
                  onChange={(e) => patch({ image: e.target.value })}
                />
              </div>
            </label>
            <div className="fields">
              <label>
                Website <small>Optional</small>
                <input placeholder="https://" value={form.website || ''} onChange={(e) => patch({ website: e.target.value })} />
              </label>
              <label>
                X account <small>Optional</small>
                <input placeholder="https://x.com/..." value={form.x || ''} onChange={(e) => patch({ x: e.target.value })} />
              </label>
            </div>
          </>
        ) : (
          <label>
            Metadata URI
            <div className="affix">
              <Link2 />
              <input
                required
                placeholder="https:// or ipfs://"
                value={form.uri}
                onChange={(e) => patch({ uri: e.target.value })}
              />
            </div>
          </label>
        )}
        <button className="link meta" type="button" onClick={() => patch({ external: !form.external })}>
          <Link2 />
          {form.external ? 'Write token details here' : 'Use a metadata URI instead'}
        </button>
        {err && (
          <p className="error" role="alert">
            {err}
          </p>
        )}
        <button className="primary full" disabled={d.configs.pending}>
          <Rocket /> {d.selected ? 'Review launch' : 'Preview launch'}
        </button>
      </form>
      <aside className="panel summary">
        <div className="split">
          <h2>
            <Eye />
            Launch preview
          </h2>
          <span className="tag">
            {d.waiting ? 'Awaiting wallet confirmation' : d.hash ? 'Transaction pending' : d.receipt?.token ? 'Token successfully created' : d.selected ? 'Ready to launch' : d.configs.pending ? 'Checking presets' : 'Draft'}
          </span>
        </div>
        <div className="badgebox">
          <TokenImage
            image={!form.external ? form.image : undefined}
            metadataURI={form.external ? form.uri : undefined}
            alt={form.name.trim() || 'Token image'}
          />
          <div>
            <h3>{form.name.trim() || 'Your token'}</h3>
            <b>${form.ticker.trim() || 'TICKER'}</b>
          </div>
          <Sparkles className="accent" />
        </div>
        <ul className="stats">
          <li>
            <Network />
            <span>Network</span>
            <strong>{network.name}</strong>
          </li>
          <li>
            <Coins />
            <span>Total supply</span>
            <strong>{c ? amountText(c.totalSupply, c.tokenDecimals) : '—'}</strong>
          </li>
          <li>
            <BadgePercent />
            <span>Owner fee{!active ? ' target' : ''}</span>
            <strong>{c ? percentage(rates(c).owner) : '1.5%'}</strong>
          </li>
          <li>
            <GraduationCap />
            <span>Graduation target</span>
            <strong>
              {c
                ? c.migrationQuoteThreshold
                  ? tokenAmount(c.migrationQuoteThreshold) + ' WETH'
                  : 'Price target'
                : '—'}
            </strong>
          </li>
          <li>
            <CircleDollarSign />
            <span>Creation fee</span>
            <strong>{c ? eth(c.poolCreationFee) : '—'}</strong>
          </li>
          <li>
            <Settings2 />
            <span>Launch settings</span>
            <button className="link" type="button" onClick={() => d.show('rules')}>
              {activeName}
            </button>
          </li>
        </ul>
        <p className="fine">
          <ShieldCheck />
          {active
            ? 'Network fees appear before you sign.'
            : c
              ? 'Proposed settings. Verify a preset before launch.'
              : 'Select a verified preset before launch.'}
        </p>
      </aside>
    </div>
  )
}

function App() {
  const d = useDesk()
  const [page, navigate] = useState(() => {
    const match = location.hash.match(/^#(?:trade=|market=)(.+)$/)
    return match ? 2 : 0
  })
  const [form, change] = useState(emptyToken)
  const [start, setStart] = useState(() => {
    const match = location.hash.match(/^#(?:trade=|market=)(.+)$/)
    return match ? decodeURIComponent(match[1]) : ''
  })
  function openMarket(address: string) {
    d.close()
    setStart(address)
    history.replaceState(null, '', '#trade=' + encodeURIComponent(address))
    navigate(2)
  }
  return (
    <>
      <header>
        <div className="bar">
          <button className="brand" onClick={() => navigate(0)}>
            <img src="/mark.svg" alt="" />
            GIWA<span>PUMP</span>
          </button>
          <nav aria-label="Launchpad">
            {pages.map(({ label, Icon }, i) => (
              <button
                key={label}
                aria-current={i === page ? 'page' : undefined}
                onClick={() => {
                  if (i === 0) history.replaceState(null, '', location.pathname)
                  if (i === 2) setStart('')
                  navigate(i)
                }}
              >
                <Icon />
                {label}
              </button>
            ))}
          </nav>
          <div className="user">
            <span className="net">
              <i />
              {network.name}
            </span>
            <button className="primary wallet" onClick={() => d.show('wallet')}>
              <Wallet />
              {d.wallet ? (d.ready ? short(d.wallet.account) : 'Switch network') : 'Connect wallet'}
            </button>
          </div>
        </div>
      </header>
      <div className="sky" aria-hidden="true"></div>
      <main>
        <div className="hero">
          <div className="heading">
            <h1>
              {pages[page].title}
              <svg viewBox="0 0 40 45" aria-hidden="true">
                <path d="M7 20 12 3M19 26 34 14M22 39 38 40" />
              </svg>
            </h1>
            <p>{pages[page].lead}</p>
          </div>
          <img src="/rocket.svg" alt="" className="rocket" />
        </div>
        {page === 0 ? (
          <Explore d={d} openMarket={openMarket} />
        ) : page === 1 ? (
          <Create d={d} form={form} change={change} />
        ) : page === 4 ? (
          <MyTokens d={d} openMarket={openMarket} />
        ) : (
          <Markets d={d} graduation={page === 3} start={start} />
        )}
        <footer>
          <span>
            Powered by <Ext href="https://ammora.org/builders">Ammora</Ext>
          </span>
          <div>
            <Ext href="https://faucet.giwa.io">
              <Droplets />
              Faucet
            </Ext>
            <button onClick={() => d.show('guide')}>
              <BookOpen />
              Guide
            </button>
            <button onClick={() => d.show('rules')}>
              <Settings2 />
              Settings
            </button>
          </div>
        </footer>
      </main>
      <Dialogs d={d} openMarket={openMarket} viewMyTokens={() => navigate(4)} />
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
