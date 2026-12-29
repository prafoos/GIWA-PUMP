# GIWA PUMP verification

Checked on GIWA Sepolia, 28 December 2026. This record is a snapshot. On-chain data changes.

- Node.js 24, npm, exact @ammora-protocol/sdk 0.4.4. npm ci from the lockfile was also exercised in an empty dependency directory using cached packages with lifecycle scripts disabled.
- 17 offline tests passed. They cover fee derivation, launch allowlists, input precision, metadata, boundaries, graduation and a mock wallet. The mock wallet recorded zero sends on expired, cancelled or changed reviews and one send on a matching confirmation. No actual wallet was used.
- TypeScript and the Vite production build passed.
- Live read-only checks at block 45110426 verified the V4 bindings and SDK runtime pins. The Registry simulations accepted 100, 150 and 200 basis points as partner rates for the supplied schedules.
- A combined eth_call simulated creation of the proposed 1.5% Config, token and curve. The web UI uses separate transactions. A separate launch call was simulated with an existing public test Config.
- On an existing third-party example curve under Config 261, a 0.00001 WETH buy quoted 9,049.906566019 test tokens. A sale of one test token quoted 0.000000001062007408 WETH. These readings are examples, not prices to reuse and not a GIWA PUMP deployment.
- Browser checks covered the draft, missing-Config guard, recent launches, buy/sell quotes, graduation view and representative widths of 320, 390, 768, 1024, 1280 and 1363 pixels.
- No testnet or mainnet transactions were submitted. Wallet confirmation, final on-chain receipts and a live migration of your own token remain untested. No public launch configuration is included.
