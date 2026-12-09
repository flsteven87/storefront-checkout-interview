# Pinecone Supply Co. storefront

## How to run

With Node.js 20.10 or later, start the store from the repository root:

```sh
npm run dev
```

Open <http://localhost:3000>. Leave the launcher running and use a second terminal for `npm test`. Ctrl-C stops all three services. A restart reloads the original exports and discards demo transactions.

## Stack and design

Three Node.js ES module services use the built-in HTTP server, in-memory maps and no npm dependencies. The frontend serves the shop, cart, checkout, membership and admin pages. The backend on port 4000 imports the catalogs, prices orders from its own records, reserves stock and owns subscription state. The simulated payment processor on port 4242 creates payments for the authenticated backend. Both APIs allow the configured frontend origin.

The backend records the payment ID and its owner before giving the browser the client secret. Only the processor receives the card number. The browser shows the backend's status after confirmation. The backend verifies the timestamp and HMAC on the received bytes before parsing, uses a constant-time signature comparison, and applies each event ID at most once. It resolves the owner by payment ID and checks amount and currency before granting goods or membership. Subscription events fold in creation order so a late delivery cannot rewrite their chronology.

## Decisions and assumptions

Each row is a default, to confirm with the store owner.

| Decision | Default and reason |
| --- | --- |
| D1 | Import pro-annual at 19000 cents and warn about the CSV's 1900. Finance specifies ten monthly charges. |
| D2 | Treat team-monthly's `49.00` as 4900 cents and warn. Legacy delivery dlv_0019 corroborates that charge. |
| D3 | Reject TRAIL-HEADLAMP-200, TRAIL-STOVE-MINI and TRAIL-POLES-CARBON. Their supplier prices and timestamps need authoritative cents and ISO UTC values. |
| D4 | Use line 6 for MUG-CERAMIC-01 (1800 cents, October 30) and reject line 51 with a reference to the winner. Adding the two snapshots would double-count stock. |
| D5 | Reject invalid inventory, nonpositive prices, unsupported currencies, empty names and duplicate SKUs. Warn on status normalization, lowercase USD and repaired name encoding. Keep STICKER-PACK-10 at the supplied 249900 cents and flag it for review so a price correction requires owner input. Archived records remain imported and hidden. |
| D6 | Keep GIFT-CARD-100 at 10000 cents and 50 units. Flag its description for cleanup. Free text cannot override the structured fields. |
| D7 | Reserve at creation and reject quantities above available stock with 409. A decline releases the hold. This prevents competing checkouts from claiming the last unit. |
| D8 | Return the original payment when its idempotency key is reused, so a retried create cannot create a second charge. |
| D9 | Use the signed, price-matching legacy payment history for entitlement. Hana, Isaac and Jules have no qualifying payment. Report them for manual review with status `none`. |
| D10 | Treat paid and failed orders as terminal. A later event cannot decrement stock again or undo a settled order. |
| D11 | Return the customer's email, status `none` and a null plan ID for D9, giving callers the ordinary no-subscription representation. |
| D12 | On successful settlement, release the reservation and decrement inventory together so one sale consumes exactly its quantity. |

## How I checked the work

Ran the unmodified HTTP acceptance suite against the three real services started by the launcher. It passed all 54 tests across L1–L3 with zero failures or skips. For each integration or review defect, the procedure is to reproduce it through the affected service's public interface, observe the expected failure, make the smallest correction, and run the service suite and the full integration suite. The test and fix share a commit.

The 1440 × 900 browser walkthrough starts with fresh in-memory state. The screenshots in [docs/demo](docs/demo/) follow README steps 2–6:

| Step | What to inspect |
| --- | --- |
| 2 | Admin adds Summit Camp Cup at $18 with three units. The shop lists the same product, price and stock. |
| 3 | A successful test payment ending in 4242 settles the order and leaves two units. |
| 4 | The declining test card ending in 0002 leaves the cart available for retry and the stock at two. |
| 5 | Membership starts pending and becomes active after the signed payment result. |
| 6 | The import report accounts for 49 product records (40 imported, nine rejected, 38 listed) and five plan records (five imported, four listed). Physical source lines identify rejected and repaired records. |

## Known gaps and next steps

- Persist the catalog, orders, payment ownership, stock and subscription history transactionally. A process restart currently loses sales and entitlements.
- Expire abandoned reservations, with settlement and expiry coordinated, so a closed checkout cannot tie up stock indefinitely.
- Persist payment idempotency keys and processed event IDs atomically with their effects. This prevents duplicate charges and stock changes across restarts or multiple workers.
- Reconcile pending records through authenticated `GET /payments/:id` and compare amounts and currency. This catches a successful charge whose final webhook never arrived.
- The delivery queue is in memory. The default five retries start at one second and double the delay. Persist pending deliveries so a processor restart cannot silently drop a result. A failed browser confirmation can leave an order pending and its stock reserved.
- Cap request bodies before buffering to bound memory use. Define ownership and retention for idempotency keys before pruning them. A reused key returns its original payment even when the body differs.
- Review customers with legacy events on multiple plans before migration. The current fold uses the latest event’s plan terms and could misclassify an earlier payment after a plan change.
- Monitor webhook retries, exhausted deliveries, long-pending orders and import exceptions. Alert the operator before customers have to report a missing purchase.

## Working with the agent

M1 delivered the payment processor, browser flows and launcher. M2 developed the backend independently using a payment fixture. The shared milestone contracts fixed CORS, report fields, reservation semantics and payment ownership before integration. The issue inventory received an independent review during planning. The implementation history includes the backend's removal of unused customer state. M3 supplemented the fixture-based checks with a complete run across the real services and a browser walkthrough.
