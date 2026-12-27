export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.ZIPYZA_MODE === "live" &&
    process.env.DATABASE_URL
  ) {
    const { startBillingWorker } = await import("./src/server/billing.js");
    startBillingWorker();
  }
}
