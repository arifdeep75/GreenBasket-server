import assert from "node:assert/strict";

const baseUrl = new URL(
  process.env.GREENBASKET_SMOKE_BASE_URL ?? "http://127.0.0.1:5000",
);
const isLoopback = baseUrl.hostname === "localhost" || baseUrl.hostname === "127.0.0.1";

assert.ok(
  isLoopback || baseUrl.protocol === "https:",
  "Use HTTPS when running read-only acceptance checks against a remote host.",
);

async function get(path) {
  const response = await fetch(new URL(path, baseUrl), {
    method: "GET",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`${path} returned a non-JSON response (HTTP ${response.status}).`);
  }
  return { response, payload };
}

async function check(name, path, validate) {
  const result = await get(path);
  validate(result);
  console.log(`PASS ${name}`);
}

await check("API and MongoDB health", "/api/health", ({ response, payload }) => {
  assert.equal(response.status, 200);
  assert.equal(payload.success, true);
  assert.equal(payload.status, "ok");
  assert.equal(payload.database?.connected, true);
});

await check("Public product categories", "/api/products/categories", ({ response, payload }) => {
  assert.equal(response.status, 200);
  assert.equal(payload.success, true);
  assert.ok(Array.isArray(payload.data));
  assert.ok(
    payload.data.every(
      (category) =>
        typeof category.id === "string" &&
        typeof category.name === "string" &&
        Number.isInteger(category.count),
    ),
  );
});

await check("Public product listing and pagination", "/api/products?limit=1", ({ response, payload }) => {
  assert.equal(response.status, 200);
  assert.equal(payload.success, true);
  assert.ok(Array.isArray(payload.data?.products));
  assert.ok(Number.isInteger(payload.data?.pagination?.total));
  assert.ok(payload.data.products.length <= 1);
});

await check("AI assistant status", "/api/ai/status", ({ response, payload }) => {
  assert.equal(response.status, 200);
  assert.equal(payload.success, true);
  assert.equal(typeof payload.data?.available, "boolean");
});

for (const [name, path] of [
  ["Admin store management requires authentication", "/api/admin/stores"],
  ["Admin categories require authentication", "/api/admin/categories"],
  ["Admin customer management requires authentication", "/api/admin/customers"],
  ["Manager dashboard requires authentication", "/api/manager/overview"],
  ["Customer dashboard requires authentication", "/api/customer/overview"],
]) {
  await check(name, path, ({ response }) => {
    assert.equal(response.status, 401, `${path} must reject requests without a session.`);
  });
}

console.log("Read-only acceptance checks passed. No records or payments were created.");
