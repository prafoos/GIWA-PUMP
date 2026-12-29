# GIWA PUMP

GIWA Sepolia testnet launchpad built with React, TypeScript, Vite, viem and the exact Ammora SDK **0.4.4**. The app uses the wallet injected by your browser and has no wallet-signing service. Only use testnet assets.

For Malayalam setup instructions, open [START-HERE.md](./START-HERE.md).

## Start locally

1. Install Node.js 24 with npm. Extract the archive and open the **giwa-pump** folder containing package.json in VS Code.
2. Open a terminal in that folder. No environment file or image service credentials are required.

```powershell
npm ci
npm run dev
```

3. Open the local URL Vite prints, normally [http://localhost:5173](http://localhost:5173). Use a wallet-enabled browser. If PowerShell blocks the npm script, use `npm.cmd ci` and `npm.cmd run dev`. No change to the script execution policy is needed.
4. If the dev server stops, run `npm run dev` again. Never put a wallet key, seed phrase or secret RPC key into this project.

The requested installation command was `npm install --save-exact @ammora-protocol/sdk@0.4.4`. The lockfile already pins the package. Use `npm ci` for a reproducible install. Run `npm ls @ammora-protocol/sdk` to check the installed version.

| Command | Purpose |
| --- | --- |
| `npm test` | Local tests for metadata, config approval, fees, fills, transaction review and wallet guards |
| `npm run check` | TypeScript validation |
| `npm run verify` | Read GIWA, simulate registration and token creation, check a real example curve. Never signs or sends. |
| `npm run verify -- 0x…` | Replace 0x… with a funded, active V4 WETH token or curve address to check a different market. |
| `npm run build` | Type-check and build the static app in dist |
| `npm run preview` | Serve a completed local production build |

## Deployment and trust

The deployment comes from `giwaSepoliaAutoRouteDeployment` in the installed SDK. The app checks the RPC chain, the SDK's confirmation policy, V4 factory, registry and adapter relationships, protocol fee policy, and catalog runtime hashes for the factory and WETH. The standard public RPC is the catalog default. The RPC can see requests and wallet addresses used in previews. An optional public replacement can be set as `VITE_GIWA_RPC` in .env.local. Use HTTPS and GIWA Sepolia only.

The app never adopts a public Config from the leaderboard or the example market for token creation. A website name or ticker does not establish token authenticity. Public market discovery uses LaunchCreated events from the shared factory in the last 8,500 confirmed blocks and shows up to six launches. Names and tickers are untrusted text. Verify the addresses and recipients yourself.

### Operator modes

With an empty `VITE_APPROVED_CONFIGS`, the project runs in local operator mode. You can create a Config, or import an enabled, fixed-fee WETH Config with both its ID and immutable hash as its verified owner. A confirmed or imported choice is stored on this browser only. The connected creator may later differ from the operator. A Config registration does not automatically issue a token.

For a shared launchpad, first register and review your Config. Copy the ID and 32-byte hash from Launch settings or the registration receipt. Copy .env.example to .env.local and set `VITE_APPROVED_CONFIGS` to the actual `ID:0xHASH`. To offer several approved presets, supply up to twelve comma-separated pairs. Restart Vite, or rebuild for deployment. The field is public. A nonempty list disables local operator onboarding. Malformed input, mismatched hashes, disabled entries and unsupported assets cannot authorize launches. When no verified preset matches the 1.5% owner target, choose from the eligible alternatives displayed in Launch settings. There is no arbitrary custom fee override.

The app restricts **launch creation** to those presets. The Trade and Graduation tabs also allow viewing verified WETH curves from other operators on the same V4 factory. Each market uses its actual on-chain Config, not your launch fee preferences. Its partner may receive fees. A disabled Config cannot be used for new trades here.

## Proposed economics for a new Config

Ammora's operator is the partner fee recipient in this setup. The owner percentage is the nominal share of pre-graduation trading volume in the charged asset. Protocol and creator shares are part of the total trading fee. Amounts round to integer token units. An existing Config may have different terms.

| Target owner fee | Creator | Protocol | Total curve fee |
| --- | --- | --- | --- |
| 1% | 1% | 0.5% | 2.5% |
| **1.5%** | **0.5%** | **0.5%** | **2.5%** |
| 2% | 0% | 0.5% | 2.5% |

These are proposed schedules. Only registration simulations accepted by the Registry appear as choices. The 1.5% option uses 25% of the non-protocol share for the creator. The protocol takes 20% of the total curve fee. The exact split is computed with the SDK. There is no separate frontend surcharge.

The supplied proposal uses 9 token decimals, **1.2 billion total**, 800 million curve tokens, 400 million reserved for concentrated liquidity, a 0.1 WETH net graduation target and 0 ETH creation fee. Network fees still apply. The connected operator is Config owner, partner fee recipient, partner LP recipient and leftover receiver. The initial LP positions are permanently locked with a 62.5% partner and 37.5% creator allocation. Inspect these irreversible settings before signing. After graduation the proposed pool starts at 1%, with fees governed by LP rights. The pre-graduation owner rate does not continue automatically. The protocol migration fee is 0.2% of migrated liquidity. There is no separate Config migration fee in this proposal.

To use different economics, supply an independently reviewed registered Config. Do not change only the displayed percentage. Code for the proposed economics is in src/core.ts. Check capacity, quote threshold, recipients and graduation readiness together.

## Testnet walkthrough

1. **Explore without a wallet.** Open Trade. Select a recent launch or paste an Ammora V4 token or curve address. A reference curve used during testing is `0x01CA94DEdEa8354e692B528E2A620f4cA93025AB`. This is a third-party test fixture, even if its name looks similar. Its availability, reserve, status and pricing can change. Try a small buy quote, then switch to Sell and request a quote for one token if its reserve permits. This sends no transactions.
2. **Connect.** Get test ETH from the [GIWA faucet](https://faucet.giwa.io). Choose Connect wallet and authorize the connection. If needed, select Switch to GIWA Sepolia and check chain ID 91342. Test ETH pays gas. WETH is a separate ERC-20 balance. The app uses the injected EIP-1193 wallet and does not include WalletConnect.
3. **Choose launch rules.** If no Config is pinned, open Settings, then Check supported presets. Select the preferred 1.5% schedule only when offered. Review registration, the full recipients, locked LP allocation, native value, network cost and calldata. Cancel to stay read-only. If you intentionally proceed, press Confirm in wallet, review the wallet prompt and wait for the Config receipt. Record the ID and hash. Wait for the confirmed read window and refresh the local Config if necessary.
4. **Create a token.** In Create, enter a name, ticker and optional description. Optionally enter a public HTTPS or IPFS image URL; the launch preview updates immediately. The default metadata is an inline JSON data URI. You can instead provide your own hosted JSON metadata URI. Metadata on the chain is public. Review the independent launch transaction. Confirm only after reviewing the applicable fee and the creator wallet. Save the token and curve addresses from LaunchCreated.
5. **Buy.** Select the connected account at the top, then Wrap ETH if you need WETH. Preview and confirm wrapping separately. Leave ETH for gas. Open the curve on Trade, select Buy, enter WETH and choose slippage. Get quote shows expected output, minimum, fee and block. Review may offer an exact approval first. If an existing allowance is too small and nonzero, clear it first. After each receipt, obtain a fresh quote and review the next action. A successful approval never sends the swap.
6. **Sell.** Enter the token amount with its actual precision. Review the WETH output, fees and slippage. Approval is scoped to this token and verified curve. A sale needs sufficient balance and reserve. Partial sells and zero outputs stop. An oversized final buy must be reduced to the displayed consumable input and quoted again before approval.
7. **Graduate.** Open Graduation for the same market. Reaching the target changes the state to Ready to migrate. This is separate from an actual migration. Verify the reserves and the final buy receipt. Preview migration only when the curve is ready. A successful migration creates the canonical pool. Refresh after the confirmation window and open the pool on the explorer. This app stops curve trading after migration. Pool trading and fee-claim administration are outside this version.
8. **Check results.** The app waits for two confirmations and compares the submitted transaction fields with the receipt's canonical block and transaction. It parses the SDK events for registration, launch, swap and migration. Market reads use the SDK confirmation window of 12 blocks and may lag a receipt. In a timeout or replacement, check the saved last transaction link in Wallet and [the explorer](https://sepolia-explorer.giwa.io) before trying again.

## Review controls and limits

All contract writes, including wrapping, clearing an allowance, granting approval, registration and migration, start as unsigned plans. The review shows calldata, recipient, amount, fee breakdown and a network estimate for the next request only. That estimate includes execution, L1 data and the network operator fee. The wallet determines final gas costs. Plan previews expire after 90 seconds. Trades use a five-minute chain deadline measured from the snapshot. The app rechecks the account, chain, exact payload, contract reads, simulation and costs before the only wallet send call. If the network estimate increases by more than 10%, a fresh preview is required. The wallet remains the final confirmation step.

This is testnet software. The automated tests and read-only simulations do not establish a security audit or prove a signed end-to-end launch and graduation. Only use public test assets. Never fund a real-money market with this build.

## References

- [Ammora Builder Program and pinned SDK prompt](https://ammora.org/builders#launchpad-builder)
- [Ammora launchpad builder](https://docs.ammora.org/#launchpad-builder) and [lifecycle guide](https://docs.ammora.org/guides/launchpad)
- [AmmoraLabs examples](https://github.com/AmmoraLabs/ammora-examples), especially the launch, trading and fee-sharing examples
- [The installed package version](https://www.npmjs.com/package/@ammora-protocol/sdk/v/0.4.4)
- [GIWA network fees](https://docs.giwa.io/giwa-chain/en/network-information/transaction-fees)

The guide referenced release 0.4.3 during development. This code uses the actual 0.4.4 exports, including quoteExactInputAtBlock and classifyAmmoraV4ExactInputFill. It does not depend on inspectExactInputAtBlock from a different release.
