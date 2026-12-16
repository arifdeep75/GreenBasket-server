# GreenBasket-server

Backend API for **GreenBasket — Smart Grocery Marketplace & Delivery System**.

GreenBasket connects customers with grocery stores so they can browse products, manage a cart, place orders, pay securely, and track delivery. Store Managers manage their own store's products, inventory, and orders, while Admins oversee the platform.

## Live API

- Local: `http://localhost:5000`
- Production: _to be added after deployment_

## Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/` | API information |
| GET | `/api/health` | Service and MongoDB connection status (`200` when connected, `503` otherwise) |
| GET | `/api/admin/overview` | Admin-only live account, store, product, order, and paid-revenue totals |
| GET | `/api/admin/transactions` | Admin-only paginated payment transaction list; supports `status=all|paid|unpaid|failed|cancelled` |
| POST | `/api/admin/managers` | Admin-only manager and store creation; returns a generated temporary password once |
| GET | `/api/manager/overview` | Manager-only inventory and order totals for the assigned store |
| GET | `/api/manager/products` | List active products for the manager's assigned store |
| POST | `/api/manager/products` | Add a product to the manager's assigned store (multipart image upload) |
| PATCH | `/api/manager/products/:id` | Update a product belonging to the manager's assigned store |
| DELETE | `/api/manager/products/:id` | Deactivate a product belonging to the manager's assigned store |
| GET | `/api/customer/overview` | Customer-only order totals and recent orders |
| POST | `/api/orders/checkout` | Customer checkout; verifies prices and stock, creates store-specific orders, and starts payment |
| GET | `/api/payments/options` | Public availability of SSLCommerz and cash on delivery |
| GET | `/api/payments/checkout/:checkoutId` | Customer-only payment and order status |
| GET/POST | `/api/payments/success`, `/fail`, `/cancel` | SSLCommerz payment callbacks |
| POST | `/api/payments/ipn` | SSLCommerz server-to-server payment notification |
| GET | `/api/uploads/:id` | Read a public product image stored in MongoDB GridFS |
| GET | `/api/products` | Active product catalogue with search, filters, sorting, and pagination |

Public sign-up always creates customer accounts. Store managers must be provisioned by an administrator.
`npm run seed:products` also creates store records and links seeded products to them. Checkout verifies current product prices and stock, reserves inventory transactionally, and creates one order per store for multi-store baskets. Paid revenue is aggregated from successful payment transaction records.
Product image uploads accept JPEG, PNG, or WebP files up to 5 MB and are stored in MongoDB GridFS.

## Tech Stack & Packages

- **Runtime:** Node.js, TypeScript (ESM), Express 5
- **Database:** MongoDB Atlas with Mongoose
- **Security & validation:** Helmet, CORS, Zod, dotenv
- **Development:** tsx (watch mode), TypeScript compiler
- **Authentication (upcoming):** Better Auth with MongoDB adapter

## Getting Started

```bash
npm install
# Create .env locally with the required settings below and in src/config/env.ts
npm run dev
```

### Environment Variables

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PORT` | API port (default `5000`) |
| `CLIENT_URL` | Allowed frontend origin for CORS |
| `MONGODB_URI` | MongoDB Atlas connection string |
| `SSLCOMMERZ_STORE_ID` | SSLCommerz merchant store ID; leave blank to disable online payment |
| `SSLCOMMERZ_STORE_PASSWORD` | SSLCommerz merchant password; keep it only in the ignored `.env` |
| `SSLCOMMERZ_IS_LIVE` | `false` for sandbox (default), `true` for live payments |

`.env` files are git-ignored; only placeholder values belong in `.env.example`.
Configure the SSLCommerz success, fail, cancel, and IPN URLs as
`https://<your-api-origin>/api/payments/success`,
`https://<your-api-origin>/api/payments/fail`,
`https://<your-api-origin>/api/payments/cancel`, and
`https://<your-api-origin>/api/payments/ipn`. Online payment requires SSLCommerz
credentials; cash on delivery remains available without them.

## Scripts

- `npm run dev` — start the development server with reload
- `npm run build` — compile TypeScript to `dist/`
- `npm start` — run the compiled production server
- `npm run typecheck` — type-check without emitting files

## Related Repository

- Client: [GreenBasket-client](https://github.com/arifdeep75/GreenBasket-client)
