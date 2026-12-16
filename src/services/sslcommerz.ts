import { env } from "../config/env.js";
import { ApiError } from "../utils/api-error.js";

type SSLCommerzCustomer = {
  name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  postcode: string;
};

type SSLCommerzSession = {
  transactionId: string;
  amount: number;
  customer: SSLCommerzCustomer;
  itemCount: number;
};

type SSLCommerzValidation = {
  status?: unknown;
  tran_id?: unknown;
  val_id?: unknown;
  amount?: unknown;
  currency?: unknown;
};

type SSLCommerzSessionResponse = {
  status?: unknown;
  GatewayPageURL?: unknown;
};

function getGatewayBaseUrl(): string {
  return env.SSLCOMMERZ_IS_LIVE
    ? "https://securepay.sslcommerz.com"
    : "https://sandbox.sslcommerz.com";
}

function getCredentials(): { storeId: string; storePassword: string } {
  if (!env.SSLCOMMERZ_STORE_ID || !env.SSLCOMMERZ_STORE_PASSWORD) {
    throw new ApiError(
      503,
      "Online payment is not configured. Choose cash on delivery or contact the administrator.",
    );
  }
  return {
    storeId: env.SSLCOMMERZ_STORE_ID,
    storePassword: env.SSLCOMMERZ_STORE_PASSWORD,
  };
}

function callbackUrl(path: string): string {
  return new URL(`/api/payments/${path}`, env.CLIENT_URL).toString();
}

export async function createSSLCommerzSession(
  session: SSLCommerzSession,
): Promise<string> {
  const credentials = getCredentials();
  const fields = new URLSearchParams({
    store_id: credentials.storeId,
    store_passwd: credentials.storePassword,
    total_amount: session.amount.toFixed(2),
    currency: "BDT",
    tran_id: session.transactionId,
    success_url: callbackUrl("success"),
    fail_url: callbackUrl("fail"),
    cancel_url: callbackUrl("cancel"),
    ipn_url: callbackUrl("ipn"),
    shipping_method: "YES",
    product_name: "GreenBasket grocery order",
    product_category: "Grocery",
    product_profile: "general",
    cus_name: session.customer.name,
    cus_email: session.customer.email,
    cus_add1: session.customer.address,
    cus_add2: "",
    cus_city: session.customer.city,
    cus_postcode: session.customer.postcode,
    cus_country: "Bangladesh",
    cus_phone: session.customer.phone,
    ship_name: session.customer.name,
    ship_add1: session.customer.address,
    ship_city: session.customer.city,
    ship_postcode: session.customer.postcode,
    ship_country: "Bangladesh",
    num_of_item: String(session.itemCount),
  });

  let response: Response;
  try {
    response = await fetch(`${getGatewayBaseUrl()}/gwprocess/v4/api.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: fields,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ApiError(502, "SSLCommerz couldn't be reached. Please try again.");
  }

  let payload: SSLCommerzSessionResponse;
  try {
    payload = (await response.json()) as SSLCommerzSessionResponse;
  } catch {
    throw new ApiError(502, "SSLCommerz returned an unreadable checkout response.");
  }

  const expectedHost = env.SSLCOMMERZ_IS_LIVE
    ? "securepay.sslcommerz.com"
    : "sandbox.sslcommerz.com";
  let gatewayUrl: URL | null = null;
  if (typeof payload.GatewayPageURL === "string") {
    try {
      gatewayUrl = new URL(payload.GatewayPageURL);
    } catch {
      gatewayUrl = null;
    }
  }

  if (
    !response.ok ||
    payload.status !== "SUCCESS" ||
    !gatewayUrl ||
    gatewayUrl.protocol !== "https:" ||
    gatewayUrl.hostname !== expectedHost
  ) {
    throw new ApiError(502, "SSLCommerz couldn't start the payment session. Please try again.");
  }

  return gatewayUrl.toString();
}

export async function validateSSLCommerzTransaction(
  validationId: string,
): Promise<SSLCommerzValidation> {
  const credentials = getCredentials();
  const url = new URL(`${getGatewayBaseUrl()}/validator/api/validationserverAPI.php`);
  url.searchParams.set("val_id", validationId);
  url.searchParams.set("store_id", credentials.storeId);
  url.searchParams.set("store_passwd", credentials.storePassword);
  url.searchParams.set("format", "json");

  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new ApiError(502, "The payment could not be verified with SSLCommerz. Please try again.");
  }

  if (!response.ok) {
    throw new ApiError(502, "SSLCommerz couldn't verify the payment right now.");
  }

  try {
    return (await response.json()) as SSLCommerzValidation;
  } catch {
    throw new ApiError(502, "SSLCommerz returned an unreadable payment validation response.");
  }
}
