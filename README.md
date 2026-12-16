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
| POST | `/api/admin/managers` | Admin-only manager and store creation; returns a generated temporary password once |
| GET | `/api/manager/overview` | Manager-only inventory and order totals for the assigned store |
| GET | `/api/customer/overview` | Customer-only order totals and recent orders |
| GET | `/api/products` | Active product catalogue with search, filters, sorting, and pagination |

Public sign-up always creates customer accounts. Store managers must be provisioned by an administrator.
`npm run seed:products` also creates store records and links seeded products to them. Order totals aggregate the `Order` model and remain zero until order placement is implemented.

## Tech Stack & Packages

- **Runtime:** Node.js, TypeScript (ESM), Express 5
- **Database:** MongoDB Atlas with Mongoose
- **Security & validation:** Helmet, CORS, Zod, dotenv
- **Development:** tsx (watch mode), TypeScript compiler
- **Authentication (upcoming):** Better Auth with MongoDB adapter

## Getting Started

```bash
npm install
cp .env.example .env
# Add your MongoDB Atlas connection string to .env
npm run dev
```

### Environment Variables

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PORT` | API port (default `5000`) |
| `CLIENT_URL` | Allowed frontend origin for CORS |
| `MONGODB_URI` | MongoDB Atlas connection string |

`.env` files are git-ignored; only placeholder values belong in `.env.example`.

## Scripts

- `npm run dev` — start the development server with reload
- `npm run build` — compile TypeScript to `dist/`
- `npm start` — run the compiled production server
- `npm run typecheck` — type-check without emitting files

## Related Repository

- Client: [GreenBasket-client](https://github.com/arifdeep75/GreenBasket-client)
