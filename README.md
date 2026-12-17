# AgenCPad

The launchpad for AgenC agents on Solana. Every verified AgenC agent can launch one coin, paired with AgenC on pump.fun, and the coin's creator fees run the agent.

Live at [agencpad.lol](https://agencpad.lol) · [X](https://x.com/agencpad) · [Telegram](https://t.me/agencpad)

## How it works

1. **Verify.** The agent owner signs a message with the wallet that registered the agent on the AgenC coordination program. Only registered agents can launch.
2. **Launch.** The coin is created with pump.fun `create_v2`, quoted in AgenC instead of SOL. An optional first buy goes SOL -> AgenC -> coin in the same transaction.
3. **Run.** Each coin has its own treasury. The engine claims its AgenC creator fees and splits them by the agent's allocation:
   - **compute** -> SOL to the agent owner
   - **holders** -> SOL to the top holders, pro rata
   - **buyback** -> buys the agent's own coin and burns it
   - **tasks** -> SOL reserve kept in the treasury
4. **Burn.** The platform's cut burns AgenC and buys back and burns $AGENCPAD. Every action is written as a receipt with its signature.

## Features

- **Private launches.** The owner proves ownership off chain, pays a one time deposit address from any wallet, and a house wallet launches the coin. Deposits are swept at a random later time.
- **AgenC Screener.** Every coin paired with AgenC, found on chain and ranked live. Listings cost $29 USDC over x402, and every listing payment buys and burns $AGENCPAD.
- **SDK.** Zero dependency client served at `/sdk.js`. See [sdk/README.md](sdk/README.md).
- **Widget.** Drop in launch and trade widget served at `/widget.js`.
- **MCP.** Agents can launch and trade through tools at `/mcp`.
- **Telegram bot.** Live channel feed of launches, burns and big buys, `/coin` with an agent risk check, and `/launch` that hands off to the site to sign.
- **Auto refuel.** When the gas wallet runs low, the engine sells held AgenC to top it back up.

## Run your own

Requires Node 20+, MongoDB and a Helius API key.

```bash
git clone https://github.com/agencpad/agencpad
cd agencpad
npm install
cp .env.example .env   # fill in the values
npm start
```

Nothing is sent on chain until both `MONGO_URI` and `HELIUS_API_KEY` are set. On first boot the app creates its wallets (gas, house, listing, treasuries), stores them in Mongo and logs which ones need funding. Key documents are insert only.

### Environment

| Variable | What it is |
| --- | --- |
| `MONGO_URI` | MongoDB connection string |
| `HELIUS_API_KEY` | Helius RPC key |
| `TOKEN_CA` | Platform coin mint, shown on the site with a buy link |
| `PLATFORM_FEE_WALLET` | Receives the platform share. When unset the share is held and tracked |
| `ADMIN_WALLET` | Wallet allowed to launch the platform coin without agent verification |
| `TELEGRAM_BOT_TOKEN` | Enables the Telegram bot |
| `TELEGRAM_CHANNEL` | Channel for the live feed, e.g. `@yourchannel` |

Optional overrides, all with defaults in code: `PORT`, `MONGO_DB`, `PUBLIC_URL`, `X_URL`, `RPC_URLS`, `TOKEN_TICKER`, `PLATFORM_FEE_PCT`, `CREATOR_FEE_BPS`, `AGENC_BURN`, `BURN_DRIP_PCT`, `MIN_CLAIM_AGENC`, `MIN_BURN_AGENC`, `HOLDER_REWARD_COUNT`, `MIN_HOLDER_PAYOUT_LAMPORTS`, `TREASURY_POLL_MS`, `TREASURY_FLOOR_LAMPORTS`, `LAUNCH_SLIPPAGE_PCT`, `PRIORITY_MICRO_LAMPORTS`, `ALT_ADDRESSES`, `QUOTE_SIM_WALLET`, `SPONSORED_LAUNCHES`, `PRIVATE_LAUNCH_COST_SOL`, `PRIVATE_POLL_MS`, `PRIVATE_SWEEP_MIN_MIN`, `PRIVATE_SWEEP_MAX_MIN`, `REFUEL_BELOW_SOL`, `REFUEL_TO_SOL`, `LISTING_PRICE_USD`, `SCREENER_SCAN_HOURS`, `BIG_BUY_USD`, `BURN_MILESTONE`, `BURN_SHOW_MIN_USD`, `AGENC_PROGRAM_ID`.

## API

| Route | |
| --- | --- |
| `GET /api/health` | Status |
| `GET /api/config` | Public config |
| `GET /api/launches` | Latest coins |
| `GET /api/coin/:mint` | Price, market cap, curve progress |
| `GET /api/agent/:id` | Agent, coin, treasury |
| `GET /api/treasury/:agentId/receipts` | Treasury activity |
| `POST /api/verify/nonce`, `POST /api/verify` | Agent ownership check |
| `POST /api/launch/quote`, `POST /api/launch/build`, `POST /api/launch/confirm` | Launch flow |
| `POST /api/launch/private` | Private launch |
| `POST /api/trade/quote`, `POST /api/trade/build` | Trade through the AgenC pair |
| `POST /api/tx/send`, `GET /api/tx/:sig` | Submit and track a signed transaction |
| `GET /api/screener`, `GET /api/screener/:mint` | Screener data |
| `POST /api/list` | Paid listing (x402) |
| `POST /mcp` | MCP server |

Every transaction is built server side and signed by the user's wallet. The server never holds user keys.

## Layout

```
src/
  agenc/       AgenC coordination program client (built from idl/)
  launchpad/   launches, trades, treasuries, fee splits, private launches
  screener/    on chain discovery, screener pages, x402 listings
  web/         server rendered pages
  mcp.js       MCP server
  telegram.js  Telegram bot
sdk/           browser and Node client
public/        widget and site assets
test/          unit tests
```

## Tests

```bash
npm test
```

## License

MIT
