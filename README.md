# GreenBasket-server

Backend API for **GreenBasket — Smart Grocery Marketplace & Delivery System**.

GreenBasket connects customers with grocery stores so they can browse products, manage a cart, place orders, pay securely, and track delivery. Store Managers manage their own store's products, inventory, and orders, while Admins oversee the platform.

## Live API

- Local: `http://localhost:5000`
- Production: `https://green-basket-server.vercel.app`

## Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/` | API information |
| GET | `/api/health` | Service and MongoDB connection status (`200` when connected, `503` otherwise) |
| GET | `/api/admin/overview` | Admin-only live account, store, product, order, and paid-revenue totals |
| GET | `/api/admin/transactions` | Admin-only paginated payment transaction list; supports `status=all|paid|unpaid|failed|cancelled` |
| GET | `/api/admin/managers` | Admin-only list of store manager accounts and assigned stores |
| PATCH | `/api/admin/managers/:managerId/status` | Admin-only manager activation control; inactive managers are blocked from protected manager APIs |
| POST | `/api/admin/managers` | Admin-only manager and store creation; returns a generated temporary password once |
| GET | `/api/admin/customers` | Admin-only searchable, paginated customer list with account status |
| PATCH | `/api/admin/customers/:customerId/status` | Activate or deactivate a customer; deactivation revokes their sessions and prevents new ones |
| GET | `/api/admin/stores` | Admin-only stores, assigned managers, and product/order counts |
| PATCH | `/api/admin/stores/:storeId` | Admin-only store name, address, and availability updates; linked product details stay synchronized |
| GET | `/api/admin/categories` | Admin-only live product categories and active catalogue counts |
| POST | `/api/admin/categories` | Add an active product category |
| PATCH | `/api/admin/categories/:categoryId` | Rename, activate, or deactivate a category while preserving product references |
| GET | `/api/manager/overview` | Manager-only inventory and order totals for the assigned store |
| GET | `/api/manager/orders` | Manager-only paginated order list and status actions for the assigned store |
| PATCH | `/api/manager/orders/:id/status` | Advance or cancel an assigned-store order; cancellation restores reserved stock |
| GET | `/api/manager/products` | List active products for the manager's assigned store |
| POST | `/api/manager/products` | Add a product to the manager's assigned store (multipart image upload) |
| PATCH | `/api/manager/products/:id` | Update a product belonging to the manager's assigned store |
| DELETE | `/api/manager/products/:id` | Deactivate a product belonging to the manager's assigned store |
| GET | `/api/customer/overview` | Customer-only order totals and recent orders |
| GET | `/api/customer/orders` | Customer-only paginated order history with items, delivery details, payment status, and status filter |
| PATCH | `/api/customer/orders/:id/cancel` | Customer-only cancellation for eligible unpaid orders; restores reserved stock and cancels the payment record when every linked order is cancelled |
| GET | `/api/analytics/admin` | Admin-only MongoDB aggregation analytics: 6-month paid revenue trend, order-status split, top stores, category sales, top products, payment methods |
| GET | `/api/analytics/manager` | Store-scoped aggregation analytics: monthly orders and paid sales, order-status split, top products, low-stock products, availability counts |
| GET | `/api/analytics/customer` | Customer-only aggregation analytics: 6-month spending trend, order-status split, lifetime summary |
| GET | `/api/ai/status` | Reports whether the Gemini grocery assistant has an API key configured |
| POST | `/api/ai/chat` | Gemini grocery assistant: answers grocery questions and recommends in-stock catalogue products |
| POST | `/api/orders/checkout` | Customer checkout; verifies prices and stock, creates store-specific orders, and starts payment |
| GET | `/api/payments/options` | Public availability of Stripe and cash on delivery |
| GET | `/api/payments/checkout/:checkoutId` | Customer-only payment and order status |
| POST | `/api/payments/stripe/confirm` | Customer-only callback verification used by `/success` and `/fail`; verifies the Stripe Checkout Session and finalizes a paid or expired payment idempotently |
| POST | `/api/payments/stripe/cancel` | Customer-only callback used by `/cancel`; expires an open Stripe session, marks payment/orders cancelled, and restores reserved stock (finalizes as paid if Stripe already charged) |
| POST | `/api/payments/stripe/webhook` | Stripe-signed payment and checkout-expiration events |
| GET | `/api/uploads/:id` | Read a public product image stored in MongoDB GridFS |
| GET | `/api/products` | Active product catalogue with search, filters, sorting, and pagination |

Public `POST /api/auth/sign-up/email` creates customer accounts by default. Applicants may choose the `manager` role and must provide an unassigned store name and address; the backend creates the assigned store with the account. Administrators can also provision manager credentials from the admin dashboard, which returns a generated temporary password once. Deactivating a manager blocks their protected manager APIs.
`npm run seed:products` also creates store records and links seeded products to them. Checkout verifies current product prices and stock, reserves inventory transactionally, and creates one order per store for multi-store baskets. Paid revenue is aggregated from successful payment transaction records.
Product image uploads accept JPEG, PNG, or WebP files up to 5 MB and are stored in MongoDB GridFS.
Public catalogue and grocery-assistant product results include only active products from active stores. Managers may create or update products only with an active category.

Run the read-only API acceptance checks against a local server with `npm run test:acceptance`. To check a deployed API, set `GREENBASKET_SMOKE_BASE_URL` to its HTTPS origin first. The checks do not submit orders, payments, or other write requests.

## Tech Stack & Packages

- **Runtime:** Node.js, TypeScript (ESM), Express 5
- **Database:** MongoDB Atlas with Mongoose
- **Security & validation:** Helmet, CORS, Zod, dotenv
- **Development:** tsx (watch mode), TypeScript compiler
- **Authentication:** Better Auth with MongoDB adapter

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
| `STRIPE_SECRET_KEY` | Stripe secret API key; keep it only in the ignored `.env` |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret; keep it only in the ignored `.env` |
| `GEMINI_API_KEY` | Google Gemini API key from Google AI Studio for the grocery assistant (server-side only) |
| `GEMINI_MODEL` | Gemini model name (default `gemini-flash-lite-latest`, Google's auto-updating Flash-Lite alias; can be set to e.g. `gemini-3.5-flash`) |
| `GEMINI_API_BASE_URL` | Gemini API base URL (default `https://generativelanguage.googleapis.com`) |

The grocery assistant stays disabled, and `/api/ai/status` reports
`available: false`, until `GEMINI_API_KEY` is set on the server. The key is
never sent to the browser. Chat requests are rate-limited per IP and answered
with in-stock products from the live catalogue.

Both Stripe values must be configured to enable card checkout. Checkout sessions
charge in BDT; verify that your Stripe account can process this currency. In
Stripe Dashboard, configure the webhook URL as
`https://<your-api-origin>/api/payments/stripe/webhook` and subscribe to
`checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`checkout.session.async_payment_failed`, and `checkout.session.expired`.
For local development, forward events with
`stripe listen --forward-to localhost:5000/api/payments/stripe/webhook` and use
the signing secret printed by Stripe CLI in your local `.env`. Stripe account
availability depends on the registered business country; see
https://stripe.com/global. Cash on delivery works without Stripe credentials.

## Scripts

- `npm run dev` — start the development server with reload
- `npm run build` — compile TypeScript to `dist/`
- `npm start` — run the compiled production server
- `npm run typecheck` — type-check without emitting files

## Related Repository

- Client: [GreenBasket-client](https://github.com/arifdeep75/GreenBasket-client)
