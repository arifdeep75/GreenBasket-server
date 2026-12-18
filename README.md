# GreenBasket-server

Backend API for **GreenBasket — Smart Grocery Marketplace & Delivery System**.

GreenBasket connects customers with local grocery stores so they can browse products, manage a cart, place orders, pay securely, and track delivery. Store managers manage their own store's products, inventory, and orders, while administrators oversee the platform.

## Live Links

- Production API: `https://green-basket-server.vercel.app`
- Local API: `http://localhost:5000`
- Client: [https://green-basket-client.vercel.app](https://green-basket-client.vercel.app)
- Client repository: [GreenBasket-client](https://github.com/arifdeep75/GreenBasket-client)

## Features

- Role-based authentication with Better Auth: customer, store manager, and admin roles
- Email/password auth with strong password rules, optional Google OAuth, and forgot/reset password flows
- Admin and manager account activation/deactivation; deactivated accounts cannot create new sessions
- Public catalogue of active products from active stores only
- Product search, category/offers/featured filters, store filter (by store ID or name), effective-price range filter (`minPrice`/`maxPrice`), sorting, and pagination
- Live category and store directories with active product counts
- Customer cart with stock-aware quantities and guest-cart merge on sign-in
- Wishlist, product reviews for delivered purchases, and admin-managed coupons with checkout validation
- Transactional checkout with price/stock verification, inventory reservation, coupon support, and one order per store for multi-store baskets
- Stripe Checkout (BDT) with webhook and callback verification, plus cash on delivery
- Customer order history and eligible unpaid-order cancellation with stock restoration
- Store manager product CRUD in the assigned store, multipart image uploads stored in MongoDB GridFS, order status management, and low-stock insights
- Admin dashboards for managers, stores, categories, customers, transactions, coupons, and platform analytics
- Basket Buddy grocery assistant powered by Google Gemini (when configured), with per-IP rate limiting and in-stock catalogue recommendations
- Health endpoint reporting API and MongoDB connection status

## Tech Stack and Packages

- **Runtime:** Node.js 20+, TypeScript (ESM), Express 5
- **Database:** MongoDB Atlas with Mongoose and the native MongoDB driver
- **Authentication:** Better Auth with the MongoDB adapter
- **Security and validation:** Helmet, CORS, Zod, dotenv
- **Payments:** Stripe Checkout and signed webhooks
- **Email:** Resend API or SMTP via Nodemailer (password-reset emails)
- **AI:** Google Gemini API (optional)
- **Uploads:** Multer with MongoDB GridFS
- **Development:** tsx (watch mode), TypeScript compiler

## Project Structure

```text
src/
  app.ts          Express app, middleware, route mounting, and Vercel handler
  index.ts        Local HTTP server entry point and graceful shutdown
  config/         Environment schema, Better Auth, MongoDB/Mongoose, mailer, seed scripts
  middleware/     Auth guards, error handling, and 404 handler
  models/         Mongoose models (user/admin data, stores, products, categories,
                  carts, orders, payments, coupons, reviews, wishlists)
  routes/         Health, auth-backed admin/manager/customer, products, cart,
                  orders, payments, bonus, analytics, AI, and uploads endpoints
  services/       Checkout workflow, Stripe client, and image storage helpers
  utils/          API errors and active-store product scoping
scripts/
  safe-acceptance.mjs   Read-only API smoke checks
```

## Getting Started

Requires Node.js 20+, npm, and a MongoDB database (Atlas or local). Optional integrations (Stripe, Google OAuth, email delivery, Gemini) can be enabled later through environment variables.

```bash
npm install
# Create a .env file in the project root with the required values from the table below
npm run seed:products   # Optional: upsert demo stores and grocery products
npm run seed:admin      # Optional: create or promote an admin (requires ADMIN_PASSWORD)
npm run dev
```

The API starts at `http://localhost:5000`. Verify it with `GET http://localhost:5000/api/health`; the endpoint returns `200` when MongoDB is connected and `503` otherwise.

`CLIENT_URL` must match the allowed frontend origin for CORS and trusted auth redirects. For local development it defaults to `http://localhost:3000`. In production, set it to the deployed frontend origin. `BETTER_AUTH_URL` is the base URL Better Auth uses for generated links and trusted origins (default `http://localhost:3000`; set it to your public app origin when deployed).

## Environment Variables

Actual credentials, connection strings, API keys, and secrets are intentionally not included in this README. Create `.env` locally (it is gitignored) or configure the values in your hosting provider's project settings. The server validates the schema in `src/config/env.ts` on startup and exits if required values are missing or invalid.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | No | `development`, `test`, or `production` (default `development`; production is detected automatically on Vercel deployments). |
| `PORT` | No | Local API port (default `5000`). |
| `CLIENT_URL` | No | Allowed frontend origin for CORS and trusted auth redirects (default `http://localhost:3000`). |
| `MONGODB_URI` | Yes | MongoDB connection string starting with `mongodb://` or `mongodb+srv://`. |
| `MONGODB_DB_NAME` | No | Database name (default `greenbasket`). |
| `BETTER_AUTH_SECRET` | Yes | Secret used by Better Auth; must be at least 32 characters. |
| `BETTER_AUTH_URL` | No | Base URL used by Better Auth for auth callbacks/links and trusted origins (default `http://localhost:3000`). |
| `GOOGLE_CLIENT_ID` | No | Google OAuth client ID; set together with `GOOGLE_CLIENT_SECRET` to enable Google sign-in. |
| `GOOGLE_CLIENT_SECRET` | No | Google OAuth client secret. |
| `RESEND_API_KEY` | No | Resend API key for password-reset emails; takes precedence over SMTP when set. |
| `MAIL_FROM` | No | Sender name/address for password-reset emails (default `GreenBasket <onboarding@resend.dev>`). |
| `SMTP_HOST` | No | SMTP host for password-reset emails; requires `SMTP_USER` and `SMTP_PASS` to send. |
| `SMTP_PORT` | No | SMTP port (default `587`). |
| `SMTP_SECURE` | No | `true` for implicit TLS, otherwise `false` (default `false`). |
| `SMTP_USER` | No | SMTP username. |
| `SMTP_PASS` | No | SMTP password. |
| `STRIPE_SECRET_KEY` | No | Stripe secret key; set together with `STRIPE_WEBHOOK_SECRET` to enable card checkout. |
| `STRIPE_WEBHOOK_SECRET` | No | Stripe webhook signing secret; both Stripe values must be set or both left empty. |
| `GEMINI_API_KEY` | No | Google Gemini API key for Basket Buddy; the assistant stays unavailable until this is set. |
| `GEMINI_MODEL` | No | Gemini model name (default `gemini-flash-lite-latest`). |
| `GEMINI_API_BASE_URL` | No | Gemini API base URL (default `https://generativelanguage.googleapis.com`). |
| `ADMIN_NAME` | No | Admin display name used by `npm run seed:admin` (default `GreenBasket Admin`). |
| `ADMIN_EMAIL` | No | Admin email used by `npm run seed:admin` (default `admin@greenbasket.com`). |
| `ADMIN_PASSWORD` | Only for `seed:admin` | Password used when creating or promoting the seeded admin account; never commit a real value. |

### Integration notes

- **Google OAuth:** set both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then configure the Google OAuth redirect URI for your Better Auth callback endpoint (`/api/auth/callback/google` on the public app origin).
- **Password-reset email:** the mailer uses Resend when `RESEND_API_KEY` is set, otherwise SMTP when `SMTP_HOST`, `SMTP_USER`, and `SMTP_PASS` are set. With no provider configured, development mode logs the reset link to the server console, while production logs an error and does not send the email.
- **Stripe:** both Stripe values must be configured to enable card checkout, and the server refuses to start if only one is set. Checkout sessions charge in BDT; confirm your Stripe account supports this currency. Configure the webhook URL as `https://<your-api-origin>/api/payments/stripe/webhook` and subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. For local development, forward events with `stripe listen --forward-to localhost:5000/api/payments/stripe/webhook` and put the printed signing secret in your local `.env`. Cash on delivery works without Stripe credentials.
- **Gemini assistant:** `/api/ai/status` reports `available: false` until `GEMINI_API_KEY` is configured. The key stays server-side and is never sent to the browser. Chat requests are rate-limited per IP and answered with in-stock products from the live catalogue.

## API Endpoints

All protected routes use the Better Auth session cookie. Unless noted, responses follow the `{ success: true, data: ... }` shape.

### Public and authentication

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/` | API information and health link |
| GET | `/api/health` | Service and MongoDB connection status (`200` when connected, `503` otherwise) |
| GET | `/api/products` | Active product catalogue with search, filters, sorting, and pagination |
| GET | `/api/products/categories` | Active categories with active product counts |
| GET | `/api/products/stores` | Active stores with address and active product counts |
| GET | `/api/products/:id` | Single active product details |
| GET | `/api/payments/options` | Public availability of Stripe and cash on delivery |
| GET | `/api/uploads/:id` | Read an uploaded image (product image or avatar) stored in MongoDB GridFS |
| GET | `/api/ai/status` | Reports whether the Gemini grocery assistant is configured |
| POST | `/api/ai/chat` | Public rate-limited grocery assistant endpoint |
| GET | `/api/bonus/reviews/:productId` | Public product reviews with average rating and count |
| ALL | `/api/auth/*` | Better Auth endpoints: email/password sign-up and sign-in, session, sign-out, Google OAuth (when configured), forgot/reset password, and account updates |

`GET /api/products` supports these query parameters:

- `search` — case-insensitive match across product name, category, store name, and description
- `category` — category name filter (`all` or empty for no filter)
- `store` — active store filter by store ID or exact store name
- `minPrice`, `maxPrice` — inclusive price-range filter on the effective discounted price
- `offers=true` — only discounted products
- `featured=true` — only featured products
- `sort` — `price-asc`, `price-desc`, `discount`, or default newest
- `page` — page number (default `1`; out-of-range pages are clamped to the last page)
- `limit` — page size (default `8`, maximum `24`)

Public sign-up (`POST /api/auth/sign-up/email`) creates customer accounts by default. Applicants may choose the `manager` role and must provide an unassigned store name and address; the backend creates the assigned store with the account. Passwords must be at least 6 characters with at least one uppercase and one lowercase letter. Roles and account status cannot be changed through user profile updates. Deactivated accounts are blocked from creating new sessions with `403` (`ACCOUNT_DEACTIVATED`) and no session cookie.

### Customer (role: `user`)

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/customer/overview` | Customer order totals and recent orders |
| GET | `/api/customer/orders` | Paginated order history with items, delivery details, and payment status; supports `status`, `page`, and `limit` |
| PATCH | `/api/customer/orders/:id/cancel` | Cancel an eligible unpaid order; restores reserved stock and cancels the payment record when every linked order is cancelled |
| GET | `/api/cart` | Current customer cart with live product/stock data |
| POST | `/api/cart/items` | Add a product to the cart (`productId`, `quantity`) |
| PATCH | `/api/cart/items/:productId` | Update a cart item quantity, capped to available stock |
| DELETE | `/api/cart/items/:productId` | Remove one product from the cart |
| DELETE | `/api/cart` | Clear the cart |
| POST | `/api/cart/merge` | Merge guest cart items into the signed-in customer's cart |
| GET | `/api/bonus/wishlist` | Customer wishlist with live product details |
| PUT | `/api/bonus/wishlist/:productId` | Save a product to the wishlist |
| DELETE | `/api/bonus/wishlist/:productId` | Remove a product from the wishlist |
| POST | `/api/bonus/coupons/validate` | Validate a coupon code against a subtotal and return the discount |
| POST | `/api/bonus/reviews` | Submit a review for a delivered purchased product (one review per product per order) |
| POST | `/api/orders/checkout` | Validate prices and stock, reserve inventory, split store orders, apply an optional coupon, and start Stripe or cash-on-delivery checkout |
| GET | `/api/payments/checkout/:checkoutId` | Customer-only payment and order status for a checkout |
| POST | `/api/payments/stripe/confirm` | Customer-only callback verification used by `/success` and `/fail`; verifies the Stripe Checkout Session and idempotently finalizes a paid or expired payment |
| POST | `/api/payments/stripe/cancel` | Customer-only callback used by `/cancel`; expires an open Stripe session, cancels payment/orders, and restores reserved stock (finalizes as paid if Stripe already charged) |
| POST | `/api/uploads/avatar` | Upload a profile photo (JPEG, PNG, or WebP up to 5 MB) and receive its `/api/uploads/:id` URL |

### Payments webhook

| Method | Endpoint | Description |
| --- | --- | --- |
| POST | `/api/payments/stripe/webhook` | Stripe-signed payment and checkout-expiration events; finalizes paid/failed/cancelled checkouts idempotently |

### Store manager (role: `manager`)

All manager routes are scoped to the manager's assigned store.

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/manager/overview` | Inventory and order totals for the assigned store |
| GET | `/api/manager/orders` | Paginated store order list; supports `status`, `page`, and `limit` |
| PATCH | `/api/manager/orders/:id/status` | Advance or cancel an assigned-store order; cancellation restores reserved stock |
| GET | `/api/manager/products` | List active products for the assigned store |
| POST | `/api/manager/products` | Add a product to the assigned store (multipart image upload) |
| PATCH | `/api/manager/products/:id` | Update a product belonging to the assigned store (multipart image upload optional) |
| DELETE | `/api/manager/products/:id` | Deactivate a product belonging to the assigned store |

### Admin (role: `admin`)

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/admin/overview` | Live account, store, product, order, and paid-revenue totals |
| GET | `/api/admin/transactions` | Paginated payment transaction list with customer/order details; supports `status=all\|paid\|unpaid\|failed\|cancelled`, `page`, and `limit` |
| GET | `/api/admin/managers` | Store manager accounts and assigned stores |
| POST | `/api/admin/managers` | Create a manager account and assigned store; returns a generated temporary password once |
| PATCH | `/api/admin/managers/:managerId/status` | Activate or deactivate a manager; inactive managers are blocked from protected manager APIs |
| GET | `/api/admin/customers` | Searchable, paginated customer list with account status |
| PATCH | `/api/admin/customers/:customerId/status` | Activate or deactivate a customer; deactivation revokes their sessions and prevents new ones |
| GET | `/api/admin/stores` | Stores with assigned managers and product/order counts |
| PATCH | `/api/admin/stores/:storeId` | Update store name, address, and availability; linked product details stay synchronized |
| GET | `/api/admin/categories` | Live product categories and active catalogue counts |
| POST | `/api/admin/categories` | Add an active product category |
| PATCH | `/api/admin/categories/:categoryId` | Rename, activate, or deactivate a category while preserving product references |
| GET | `/api/bonus/coupons` | List all coupons |
| POST | `/api/bonus/coupons` | Create a percentage or fixed-value coupon (with optional minimum subtotal, expiry, usage limit, and active flag) |
| PATCH | `/api/bonus/coupons/:id` | Activate or deactivate a coupon |
| DELETE | `/api/bonus/coupons/:id` | Delete a coupon |

### Analytics

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/analytics/admin` | Admin-only MongoDB aggregation analytics: 6-month paid revenue trend, order-status split, top stores, category sales, top products, and payment methods |
| GET | `/api/analytics/manager` | Manager-only store-scoped analytics: monthly orders and paid sales, order-status split, top products, low-stock products, and availability counts |
| GET | `/api/analytics/customer` | Customer-only analytics: 6-month spending trend, order-status split, and lifetime summary |

## Business Rules and Notes

- Public catalogue, cart, and assistant results include only active products from active stores.
- Effective product price is `regularPrice` minus `discountPercent`, rounded to the nearest taka for filtering and display.
- Store managers can create or update products only with an active category and only inside their assigned store.
- Product and avatar uploads accept JPEG, PNG, or WebP images up to 5 MB and are stored in MongoDB GridFS.
- Checkout verifies current product prices and stock, reserves inventory transactionally, and creates one order per store for multi-store baskets. Paid revenue is aggregated from successful payment transaction records.
- `npm run seed:products` upserts demo stores and products by store name/product slug. `npm run seed:admin` creates a new admin, promotes an existing account, or adds a credential login to a Google-only account using `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`.

## Scripts

- `npm run dev` — start the development server with reload
- `npm run build` — compile TypeScript to `dist/`
- `npm start` — run the compiled production server
- `npm run typecheck` — type-check without emitting files
- `npm run seed:products` — seed demo stores and grocery products
- `npm run seed:admin` — create or promote the platform admin account (requires `ADMIN_PASSWORD`)
- `npm run test:acceptance` — run read-only API acceptance checks against the local server

Run the acceptance checks against a deployed API by setting `GREENBASKET_SMOKE_BASE_URL` to its HTTPS origin first. The checks do not submit orders, payments, or other write requests.

```bash
GREENBASKET_SMOKE_BASE_URL=https://green-basket-server.vercel.app npm run test:acceptance
```

## Related Repository

- Client: [GreenBasket-client](https://github.com/arifdeep75/GreenBasket-client)
