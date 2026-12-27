import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const base = process.env.ZIPYZA_BASE_URL || "http://127.0.0.1:3030";
const demoState = await fetch(base + "/api/session").then((response) =>
  response.json(),
);
assert.equal(
  demoState.mode,
  "demo",
  "Run this suite against an isolated demo server",
);
assert(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
const executablePath = [
  process.env.ZIPYZA_BROWSER_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium",
].find((file) => file && existsSync(file));
const browser = await chromium.launch({ executablePath, headless: true });
const issues = [];
const pass = (name) => console.log("OK", name);
const suffix = String(Date.now()).slice(-6);

async function newPage(options = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(11000);
  page.on("pageerror", (error) => issues.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto(base);
  return page;
}

const content = (page) => page.locator("#cards");
async function open(page, name, heading = name) {
  await page.locator("#shell").waitFor({ state: "visible" });
  const mobile = await page
    .getByRole("button", { name: "Open navigation" })
    .isVisible();
  if (mobile)
    await page.getByRole("button", { name: "Open navigation" }).click();
  await page.locator("#nav").getByRole("button", { name, exact: true }).click();
  const expected = new RegExp(
    "^" + heading.replace(/[.*+?^$\u007b\u007d()|[\]\\]/g, "\\$&"),
  );
  await content(page)
    .getByRole("heading", { name: expected, level: 2 })
    .waitFor();
  await content(page)
    .getByText("Loading…", { exact: true })
    .waitFor({ state: "hidden" });
  return content(page);
}

async function ownerApi(page, path) {
  return page.evaluate(async (route) => {
    const response = await fetch(route);
    return response.json();
  }, path);
}

try {
  const owner = await newPage({
    acceptDownloads: true,
    viewport: { width: 1420, height: 1000 },
  });
  await owner.getByRole("button", { name: "Try as owner" }).click();
  await content(owner)
    .getByRole("heading", { name: "Dashboard", exact: true })
    .waitFor();
  await content(owner).getByText("Cash collected", { exact: true }).waitFor();
  await owner.screenshot({ path: join(tmpdir(), "zipyza-next-dashboard.png") });
  pass("Owner sign-in and dashboard");

  const settings = await open(owner, "Staff Management");
  await settings
    .getByRole("button", { name: "Add staff", exact: true })
    .click();
  await settings.locator('[name="name"]').fill("Browser Clerk " + suffix);
  await settings
    .locator('[name="email"]')
    .fill("clerk-" + suffix + "@example.test");
  await settings.locator('[name="loginId"]').fill("clerk-" + suffix);
  await settings.locator('[name="password"]').fill("test-password-" + suffix);
  await settings.locator("summary").filter({ hasText: "Harbor House" }).click();
  await settings
    .getByText("Include Harbor House", { exact: false })
    .locator("input")
    .check();
  for (const [module, grant] of [
    ["Dashboard", "view"],
    ["New Entry", "add"],
    ["Pending Action", "full"],
    ["Tenants", "full"],
    ["Pending Payments", "add"],
    ["Expenses", "full"],
  ]) {
    await settings
      .getByLabel("Harbor House — " + module, { exact: true })
      .selectOption(grant);
  }
  await settings
    .getByRole("button", { name: "Create staff account", exact: true })
    .click();
  await settings
    .getByRole("row")
    .filter({ hasText: "Browser Clerk " + suffix })
    .waitFor();
  pass("Staff provisioning through the owner form");

  const staff = await newPage();
  await staff.getByLabel("Email or staff login ID").fill("clerk-" + suffix);
  await staff
    .getByLabel("Password", { exact: true })
    .fill("test-password-" + suffix);
  await staff.getByRole("button", { name: "Sign in", exact: true }).click();
  const entry = await open(staff, "New Entry");
  const phone = "0000" + suffix;
  const tenantName = "Browser Tenant " + suffix;
  await entry.locator('input[name="name"]').fill(tenantName);
  await entry.locator('input[name="phone"]').fill(phone);
  await entry.locator('input[name="room"]').fill("T" + suffix);
  await entry
    .getByRole("button", { name: "Create entry", exact: true })
    .click();
  await entry.getByRole("row").filter({ hasText: tenantName }).waitFor();

  const pending = await open(staff, "Pending Action");
  await pending
    .getByRole("row")
    .filter({ hasText: tenantName })
    .getByRole("button", { name: "View Details" })
    .click();
  await pending.getByRole("button", { name: "Configure & Submit" }).click();
  await pending.locator('select[name="package"]').selectOption("Monthly stay");
  await pending.getByRole("button", { name: "Submit for Approval" }).click();
  await pending
    .getByRole("row")
    .filter({ hasText: tenantName })
    .getByText("Awaiting Approval")
    .waitFor();

  const approval = await open(owner, "Change Approval");
  await approval
    .getByRole("row")
    .filter({ hasText: tenantName })
    .getByRole("button", { name: "View Details" })
    .click();
  await approval.getByRole("button", { name: "Approve & Activate" }).click();
  await approval
    .getByRole("heading", { name: "Change Approval", exact: true })
    .waitFor();
  const tenants = await open(owner, "Tenants");
  await tenants.getByRole("row").filter({ hasText: tenantName }).waitFor();
  pass("Staff tenant entry, configuration, owner approval, and tenant list");

  const payment = await open(staff, "Pending Payments");
  const tenantDue = payment
    .getByRole("row")
    .filter({ hasText: "Diya Kulkarni" });
  await tenantDue.getByRole("button", { name: "Mark Payment" }).click();
  await payment.locator('input[name="amount"]').fill("100");
  await payment.locator('select[name="mode"]').selectOption("Cash");
  await payment.getByRole("button", { name: "Submit for Approval" }).click();
  await tenantDue.getByText("Awaiting owner approval").waitFor();
  const paymentReviews = await open(owner, "Change Approval");
  await paymentReviews
    .getByRole("row")
    .filter({ hasText: "Diya Kulkarni" })
    .getByRole("button", { name: "View Details" })
    .click();
  await paymentReviews
    .getByRole("button", { name: "Approve", exact: true })
    .click();
  await paymentReviews
    .getByRole("heading", { name: "Change Approval", exact: true })
    .waitFor();
  assert(
    (await ownerApi(owner, "/api/workspace")).data.Payments.some(
      (row) =>
        row.invoice === "inv-demo-3" &&
        row.amount === 100 &&
        row.mode === "Cash",
    ),
  );
  pass("Staff receipt verification and owner approval");

  const expenses = await open(staff, "Expenses");
  await expenses.getByLabel("Category", { exact: true }).fill("Supplies");
  await expenses
    .getByLabel("Item", { exact: true })
    .fill("Browser item " + suffix);
  await expenses.getByLabel("Rate", { exact: true }).fill("75");
  await expenses.getByRole("button", { name: "Submit expense" }).click();
  const reviews = await open(owner, "Change Approval");
  await reviews
    .getByRole("row")
    .filter({ hasText: "Browser item " + suffix })
    .getByRole("button", { name: "View Details" })
    .click();
  await reviews.getByRole("button", { name: "Approve", exact: true }).click();
  await reviews
    .getByRole("heading", { name: "Change Approval", exact: true })
    .waitFor();
  assert(
    (await ownerApi(owner, "/api/workspace")).data.Expenses.some((row) =>
      row.description.includes("Browser item " + suffix),
    ),
  );
  pass("Staff itemized expense, owner approval, and persisted record");

  const bill = await open(owner, "Daily Sales");
  await bill.getByLabel("POS business").selectOption("Tamarind Kitchen");
  await bill.getByRole("button", { name: "Takeaway", exact: true }).click();
  await bill.getByRole("button", { name: /^Chai/ }).click();
  await bill.getByLabel("Order reference").fill("POS-" + suffix);
  await bill.getByLabel("Payment status").selectOption("Pending");
  const popup = owner.waitForEvent("popup");
  await bill.getByRole("button", { name: "Save & print bill" }).click();
  const receipt = await popup;
  await receipt.getByRole("heading", { name: "SALES BILL" }).waitFor();
  await receipt.close();
  const saleRow = bill.getByRole("row").filter({ hasText: "POS-" + suffix });
  await saleRow.getByRole("button", { name: "Settle payment" }).click();
  await bill.locator('select[name="mode"]').selectOption("UPI");
  await bill.getByRole("button", { name: "Record payment" }).click();
  await saleRow.getByText("Paid", { exact: true }).waitFor();
  pass("POS pending bill, printable receipt, and settlement");

  const invoiceList = await open(owner, "Invoices");
  const manualResponse = owner.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/billing/manual",
  );
  const reloadedInvoices = owner.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/workspace",
  );
  await invoiceList
    .getByRole("button", { name: "Generate Manual Invoices" })
    .click();
  assert.equal((await manualResponse).status(), 200);
  await reloadedInvoices;
  await invoiceList
    .getByRole("row")
    .filter({ hasText: "INV-Z001" })
    .getByRole("button", { name: "View Details" })
    .click();
  const invoicePopup = owner.waitForEvent("popup");
  await invoiceList
    .getByRole("button", { name: "Preview / Print / Save PDF" })
    .click();
  const print = await invoicePopup;
  await print.getByRole("heading", { name: "INVOICE", exact: true }).waitFor();
  await print.close();
  pass("Invoice list, manual billing, and printable invoice");

  const reports = await open(owner, "Reports");
  await reports.getByLabel("Report type").selectOption("Customer Ledger");
  await reports
    .getByRole("columnheader", { name: "Credit", exact: true })
    .waitFor();
  const waitExport = owner.waitForEvent("download");
  await reports.getByRole("button", { name: "Export report" }).click();
  assert.equal((await waitExport).suggestedFilename(), "Customer Ledger.xlsx");
  pass("Customer Ledger report and XLSX export");

  const mobile = await newPage({
    viewport: { width: 390, height: 840 },
    isMobile: true,
    hasTouch: true,
  });
  await mobile.getByRole("button", { name: "Try as owner" }).click();
  await open(mobile, "Tenants");
  const pageWidth = await mobile.evaluate(() => [
    window.innerWidth,
    document.documentElement.scrollWidth,
  ]);
  assert.equal(pageWidth[0], pageWidth[1]);
  await mobile.screenshot({ path: join(tmpdir(), "zipyza-next-mobile.png") });
  assert.deepEqual(issues, []);
  pass("Mobile navigation and tenant view");
} finally {
  await browser.close();
}
