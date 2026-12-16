import Stripe from "stripe";
import { env } from "../config/env.js";
import { ApiError } from "../utils/api-error.js";

let stripeClient: Stripe | null = null;

export function isStripeConfigured(): boolean {
  return Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);
}

export function getStripeClient(): Stripe {
  if (!env.STRIPE_SECRET_KEY) {
    throw new ApiError(503, "Stripe payments are not configured.");
  }
  stripeClient ??= new Stripe(env.STRIPE_SECRET_KEY);
  return stripeClient;
}

export async function createStripeCheckoutSession(input: {
  checkoutId: string;
  amount: number;
  customerEmail: string;
  itemCount: number;
  storeCount: number;
}): Promise<Stripe.Checkout.Session> {
  const stripe = getStripeClient();
  const successUrl = new URL("/checkout/result", env.CLIENT_URL);
  successUrl.searchParams.set("state", "success");
  successUrl.searchParams.set("checkout", input.checkoutId);

  const cancelUrl = new URL("/checkout/result", env.CLIENT_URL);
  cancelUrl.searchParams.set("state", "cancelled");
  cancelUrl.searchParams.set("checkout", input.checkoutId);

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    allowed_payment_method_types: ["card"],
    line_items: [
      {
        price_data: {
          currency: "bdt",
          product_data: {
            name: "GreenBasket grocery order",
            description: `${input.itemCount} items from ${input.storeCount} store${input.storeCount === 1 ? "" : "s"}`,
          },
          unit_amount: Math.round(input.amount * 100),
        },
        quantity: 1,
      },
    ],
    customer_email: input.customerEmail,
    client_reference_id: input.checkoutId,
    metadata: { checkoutId: input.checkoutId },
    success_url: successUrl.toString(),
    cancel_url: cancelUrl.toString(),
  });

  if (!session.url) {
    throw new ApiError(502, "Stripe didn't return a checkout URL. Please try again.");
  }
  return session;
}
