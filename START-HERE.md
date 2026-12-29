# GIWA PUMP തുടങ്ങാൻ

## Windows, VS Code

1. Node.js 24 ഇൻസ്റ്റാൾ ചെയ്തിട്ടുണ്ടെന്ന് ഉറപ്പാക്കുക. ZIP extract ചെയ്യുക.
2. VS Code-ൽ **File → Open Folder** വഴി package.json ഉള്ള giwa-pump ഫോൾഡർ തുറക്കുക.
3. **Terminal → New Terminal** തുറന്ന് താഴെയുള്ള കമാൻഡുകൾ ഓരോന്നായി നൽകുക.

```powershell
npm ci
npm run dev
```

ടെർമിനലിൽ കാണിക്കുന്ന localhost ലിങ്ക് browser-ൽ തുറക്കുക. PowerShell തടസ്സപ്പെടുത്തിയാൽ `npm.cmd ci` എന്നും `npm.cmd run dev` എന്നും നൽകാം. Wallet private key, seed phrase, image service credentials എന്നിവ ആവശ്യമില്ല.

## ആദ്യം പണം ചെലവാക്കാതെ പരിശോധിക്കാം

**Trade** തുറന്ന് പട്ടികയിൽ ഒരു token എടുക്കുക. അല്ലെങ്കിൽ README-യിലെ test curve address നൽകാം. ചെറുതായി WETH തുക നൽകി **Get quote** അമർത്തുക. Buy, Sell രണ്ടും പരിശോധിക്കാം. **Graduation** തുറന്നാൽ അതേ curve എത്രത്തോളം ലക്ഷ്യത്തിലെത്തി എന്നു കാണാം. തുക കാണുന്നതുകൊണ്ട് മാത്രം ഇടപാട് നടക്കില്ല.

## സ്വന്തം Launchpad സജ്ജമാക്കാൻ

1. GIWA Sepolia test ETH [faucet](https://faucet.giwa.io) വഴി ലഭ്യമാക്കുക. Testnet wallet ഉള്ള browser-ൽ **Connect wallet** തിരഞ്ഞെടുക്കുക. Chain ID 91342 ആണെന്ന് ഉറപ്പാക്കുക.
2. ആദ്യമായി **Settings → Check supported presets** തുറക്കുക. 1.5% ലഭ്യമാണെങ്കിൽ ആ ഓപ്ഷൻ തിരഞ്ഞെടുക്കാം. മറ്റൊരു നിരക്ക് വേണമെങ്കിൽ പരിശോധിച്ച് ലഭ്യമായവയിൽ നിന്ന് തിരഞ്ഞെടുക്കുക.
3. ആദ്യം കാണിക്കുന്നത് നിയമങ്ങൾ രജിസ്റ്റർ ചെയ്യാനുള്ള preview ആണ്. പുതിയ നിർദേശത്തിൽ ആകെ trading fee 2.5% ആണ്. 1.5% operator-നും 0.5% creator-നും 0.5% Ammoraയ്ക്കും ലഭിക്കും. Token supply 120 കോടിയാണ്. അതിൽ 80 കോടി curve-ലും 40 കോടി pool-ലേക്കുള്ള കരുതൽ ശേഖരത്തിലുമാണ്. Graduation ലക്ഷ്യം 0.1 WETH ആണ്. Pool-ലെ ആദ്യ liquidity സ്ഥിരമായി lock ചെയ്യപ്പെടും. Partner വിഹിതം 62.5%, creator വിഹിതം 37.5%. ഇവയും fee ലഭിക്കുന്ന wallet-ഉം പരിശോധിക്കുക.
4. രജിസ്റ്റർ ചെയ്യാൻ തീരുമാനിച്ചാൽ മാത്രം **Confirm in wallet** അമർത്തി wallet-ലും പരിശോധിച്ച് അനുമതി നൽകുക. Config ID, hash എന്നിവ സൂക്ഷിക്കുക. ഈ ഘട്ടത്തിൽ token സൃഷ്ടിക്കില്ല.
5. **Create** തുറന്ന് പേര്, ticker, വിവരങ്ങൾ എന്നിവ നൽകുക. ആവശ്യമെങ്കിൽ public HTTPS അല്ലെങ്കിൽ IPFS Image URL ചേർക്കാം; image നൽകാതെ token സൃഷ്ടിക്കാനും കഴിയും. **Review launch** വഴി തുകയും fee-യും പരിശോധിക്കുക. അനുമതി നൽകിയാൽ മാത്രമേ token സൃഷ്ടിക്കൂ. Receipt കിട്ടിയ ശേഷം token address, curve address എന്നിവ സൂക്ഷിക്കുക. പുതിയ ഇടപാട് സ്ക്രീനിൽ കാണാൻ 12 ബ്ലോക്ക് വരെ കാത്തിരിക്കേണ്ടി വരാം.
6. വാങ്ങാൻ WETH ആവശ്യമാണ്. Wallet മെനുവിലെ **Wrap ETH** വഴി test ETH മാറ്റാം. Gas-നായി കുറച്ച് ETH ബാക്കിവയ്ക്കുക. Approval, Buy, Sell എന്നിവയ്ക്ക് പ്രത്യേകം preview, confirmation ഉണ്ട്.
7. അവസാന വാങ്ങലിനുശേഷം **Ready to migrate** ആയാൽ മാത്രമേ migration ചെയ്യാനാകൂ. അതിനും പ്രത്യേക അനുമതി വേണം. വിജയിച്ചാൽ **Graduation** സ്ക്രീനിൽ pool വിലാസം പരിശോധിക്കാം.

സ്വന്തം browser-ൽ രജിസ്റ്റർ ചെയ്ത Config മറ്റു ഉപകരണങ്ങളിൽ ഉപയോഗിക്കാൻ അതിന്റെ ID, hash എന്നിവ `VITE_APPROVED_CONFIGS` ആയി നൽകി വീണ്ടും build ചെയ്യുക. പൊതു സൈറ്റാക്കുന്നതിന് മുമ്പ് README-യിലെ **Operator modes** വായിക്കുക. സ്ഥിരീകരണം വൈകിയാൽ അതേ ഇടപാട് വീണ്ടും അയയ്ക്കുന്നതിന് മുമ്പ് explorer പരിശോധിക്കുക.

വിശദമായ ടെസ്റ്റ് ക്രമം, ഫീസ് നിയമങ്ങൾ, കമാൻഡുകൾ എന്നിവ [README.md](./README.md) ഫയലിലുണ്ട്.
