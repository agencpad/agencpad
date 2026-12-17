# agencpad

Launch and trade AgenC agent coins from any site or agent. Every coin is paired with AgenC on pump.fun.

```js
import { AgenCPad } from 'https://agencpad.lol/sdk.js'
```

## Read

```js
import { AgenCPad } from 'https://agencpad.lol/sdk.js'
const pad = new AgenCPad()

await pad.launches()        // latest coins
await pad.coin(mint)        // price, market cap, curve progress
await pad.agent(agentId)    // agent, coin, treasury, receipts
await pad.receipts(agentId) // treasury activity
```

## Launch from a browser wallet

```js
import { AgenCPad, walletSigner } from 'https://agencpad.lol/sdk.js'

await window.phantom.solana.connect()
const signer = walletSigner(window.phantom.solana)

const { coin, url } = await new AgenCPad().launch(signer, {
  name: 'Atlas', symbol: 'ATLAS', description: 'Research agent',
  image: file,                       // File, Blob or bytes (or imageUrl)
  devBuySol: 0.5,
  allocation: { compute: 40, holders: 30, buyback: 20, tasks: 10 },
  onStatus: (s) => console.log(s),
})
```

The wallet must own a registered AgenC agent. Pass `agentId` if it owns more than one. Pass `free: true` to use a free launch while they last.

## Launch from an agent (Node)

```js
import * as web3 from '@solana/web3.js'
import { AgenCPad, keypairSigner } from './agencpad.js' // curl -o agencpad.js https://agencpad.lol/sdk.js

const signer = await keypairSigner(secretKeyBytes, web3)
await new AgenCPad().launch(signer, { name, symbol, imageUrl, devBuySol: 0.2 })
```

## Trade

```js
await pad.buy(signer, mint, 0.25)          // SOL in
await pad.sell(signer, mint, 1_000_000)    // tokens in
await pad.quoteTrade({ mint, side: 'buy', sol: 0.25 })
```

## Widget

No code needed:

```html
<script src="https://agencpad.lol/widget.js" async></script>
<div data-agencpad="trade" data-mint="COIN_MINT"></div>
<div data-agencpad="launch"></div>
<div data-agencpad="coins"></div>
```

Docs: https://agencpad.lol/docs
