import {
  businessDate as today,
  expensePaid,
  invoicePaid,
  isActive,
  ledger,
  money,
  monthEnd,
  normalizeWorkspace,
  shiftDate as shiftDay,
  validDate as validBillDate,
  workspacePatch,
} from "../domain/model.js";
import {
  invoiceCandidates,
  membershipBoundary,
  membershipConfig,
  normalizeExpense,
  recordReceipt,
} from "../domain/finance.js";
import {
  applyTransfer as transfer,
  planTransfer as transferPlan,
} from "../domain/transfers.js";
import { can } from "../domain/permissions.js";
import { request as requestJson } from "./http.js";
import { icon, navigation, navigationId } from "./navigation.js";
import { renderOverview, renderStaffOverview, statusPill } from "./overview.js";
import { renderPos } from "./pos.js";
import { renderBackup, renderStaffManagement } from "./settings-view.js";

export function mountWorkspace(layout, identity, callbacks) {
  const $ = (id) => layout.querySelector("#" + id);
  const rootElement = $("cards");
  const nav = $("nav");
  const scopeControl = $("business");
  const routes = new Map(
    Object.entries(navigation).flatMap(([group, entries]) =>
      entries.map(([name, symbol, permission = name]) => [
        name,
        { group, symbol, permission },
      ]),
    ),
  );
  const abort = new AbortController();
  let current = "Workspace",
    subpage = "Dashboard",
    selectedNav = "";
  let db = normalizeWorkspace(),
    version = 0,
    staffInfo = null,
    busy = false,
    syncTicket = 0;
  let menuBusiness = "",
    posBusiness = "";
  const alert = (message) => callbacks.notify(message, "error");
  const notify = (message) => callbacks.notify(message);
  const scope = (row) =>
    !scopeControl.value || row.business === scopeControl.value;
  const arr = (key) => (db[key] ??= []);
  const uid = () => crypto.randomUUID();
  const customer = (id) => arr("Customers").find((row) => row.id === id) || {};
  const biz = () => arr("Businesses").map((row) => row.name);
  const round = (value) => Math.round(value * 100) / 100;
  const sum = (rows) =>
    rows.reduce((total, row) => total + (Number(row.amount) || 0), 0);
  const balance = (invoice) =>
    round(Number(invoice.amount) - invoicePaid(db, invoice.id));
  const active = (sub) =>
    isActive(sub) && sub.start <= today() && sub.end >= today();
  const membershipShift = shiftDay;
  const planTransfer = (target, next) => transferPlan(db, target, next);
  const applyTransfer = (target, next, change) => {
    transfer(db, target, next, change, uid);
    audit("Subscription transferred", target.id);
  };
  const billCandidates = (from, to) =>
    invoiceCandidates(db, { from, to, business: scopeControl.value });
  const validEvidence = (value) =>
    /^(?:\/api\/evidence\/[0-9a-f-]{36}$|data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$)/i.test(
      value || "",
    );

  function allowed(name) {
    return (
      identity.owner ||
      !!staffInfo?.modules?.includes(routes.get(name)?.permission)
    );
  }

  async function api(path, options) {
    try {
      return await requestJson(path, { ...options, signal: abort.signal });
    } catch (error) {
      if (error.status === 401 && !abort.signal.aborted) callbacks.expired();
      throw error;
    }
  }

  function base(name) {
    rootElement.className = "work";
    rootElement.replaceChildren(el("h2", name));
    rootElement.scrollTop = 0;
    $("crumb").textContent = [
      "Workspace",
      current === "Workspace" ? "" : current,
      name,
    ]
      .filter(Boolean)
      .join(" / ");
    $("back").hidden = name === subpage;
    return rootElement;
  }

  function openMenu(open) {
    $("sidebar").classList.toggle("open", open);
    $("shade").classList.toggle("open", open);
    $("menu").setAttribute("aria-expanded", String(open));
  }

  function markNavigation() {
    for (const button of nav.querySelectorAll("button")) {
      const selected = button.dataset.name === selectedNav;
      button.classList.toggle("active", selected);
      if (selected) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
  }

  function renderNavigation() {
    nav.replaceChildren();
    for (const [group, entries] of Object.entries(navigation)) {
      const available = entries.filter(([name]) => allowed(name));
      if (!available.length) continue;
      const section = el("section");
      section.append(el("h2", group));
      for (const [name, symbol] of available) {
        const control = btn("", () => navigate(name));
        control.dataset.name = name;
        control.append(icon(symbol), el("span", name));
        section.append(control);
      }
      nav.append(section);
    }
    markNavigation();
  }

  function refreshBusinesses() {
    const selected = scopeControl.value;
    const names = identity.owner ? biz() : staffInfo.businesses;
    scopeControl.replaceChildren(
      new Option("All businesses", ""),
      ...names.map((name) => new Option(name, name)),
    );
    if (names.includes(selected)) scopeControl.value = selected;
  }

  function titleFor(name) {
    return name === "POS Expenses" ? "Expenses" : name;
  }

  async function navigate(name, { preserveBusiness = true } = {}) {
    if (busy || abort.signal.aborted || !routes.has(name) || !allowed(name))
      return;
    const ticket = ++syncTicket;
    selectedNav = name;
    current = routes.get(name).group;
    subpage = titleFor(name);
    openMenu(false);
    markNavigation();
    $("scope-label").hidden = current === "Settings";
    if (!preserveBusiness) scopeControl.value = "";
    window.history.replaceState(null, "", "#" + navigationId(name));
    const root = base(subpage);
    const loading = el("p", "Loading…");
    loading.className = "notice";
    root.append(loading);
    try {
      if (identity.owner) {
        const result = await api("/api/workspace");
        if (ticket !== syncTicket || abort.signal.aborted) return;
        db = normalizeWorkspace(result.data);
        version = result.version;
        refreshBusinesses();
        show(subpage);
      } else {
        const module = routes.get(name).permission;
        const params = new URLSearchParams({
          module,
          business: scopeControl.value,
        });
        const result = await api("/api/staff/view?" + params);
        if (ticket !== syncTicket || abort.signal.aborted) return;
        renderStaff(base(subpage), name, module, result);
      }
    } catch (error) {
      if (ticket !== syncTicket || abort.signal.aborted) return;
      loading.textContent = error.message;
      if (error.status === 403 && scopeControl.value)
        root.append(
          btn("Show all assigned businesses", () =>
            navigate(name, { preserveBusiness: false }),
          ),
        );
      else root.append(btn("Retry", () => navigate(name)));
    }
  }

  function navigateFresh(name) {
    return navigate(name);
  }
  function dashboardContext() {
    return {
      el,
      btn,
      table,
      data: db,
      scope: scopeControl.value,
      navigate,
      viewInvoice: invoiceView,
    };
  }

  async function save(mutate) {
    if (busy) return false;
    busy = true;
    ++syncTicket;
    const original = structuredClone(db);
    const controls = [...rootElement.querySelectorAll("button:not(:disabled)")];
    controls.forEach((button) => {
      button.disabled = true;
    });
    try {
      mutate();
      const result = await api("/api/workspace", {
        method: "PUT",
        body: { version, patch: workspacePatch(original, db) },
      });
      version = result.version;
      db = normalizeWorkspace(result.data);
      refreshBusinesses();
      show(subpage);
      notify("Changes saved");
      return true;
    } catch (error) {
      db = original;
      if (!abort.signal.aborted) alert(error.message);
      return false;
    } finally {
      busy = false;
      controls.forEach((button) => {
        button.disabled = false;
      });
    }
  }

  function audit(action, id) {
    arr("History").push({
      id: uid(),
      action,
      record: id,
      date: new Date().toISOString(),
      actor: identity.name,
    });
  }

  async function generateManual(from, to) {
    if (busy) return;
    if (!validBillDate(from) || !validBillDate(to) || from > to)
      return alert("Choose a valid billing range");
    if (!window.confirm("Generate missing manual invoices in this range?"))
      return;
    busy = true;
    const controls = [...rootElement.querySelectorAll("button:not(:disabled)")];
    controls.forEach((button) => {
      button.disabled = true;
    });
    let result;
    try {
      result = await api("/api/billing/manual", {
        body: { from, to, business: scopeControl.value },
      });
    } finally {
      busy = false;
      controls.forEach((button) => {
        button.disabled = false;
      });
    }
    notify(
      result.count +
        (result.count === 1 ? " invoice generated" : " invoices generated"),
    );
    await navigate("Invoices");
  }

  function makePos(root, data, permissions) {
    renderPos(root, {
      el,
      btn,
      table,
      form,
      field: F,
      business: posBusiness || scopeControl.value,
      data,
      canCreate: (business) =>
        identity.owner
          ? arr("Businesses").some(
              (row) => row.name === business && isActive(row),
            )
          : can(permissions, business, "POS Daily Sales", "add"),
      canSettle: (business) =>
        identity.owner || can(permissions, business, "POS Daily Sales", "edit"),
      send: (body) => api("/api/pos/sales", { body }),
      reload: async (business) => {
        posBusiness = business;
        await navigate("Daily Sales");
      },
      notify: callbacks.notify,
    });
  }

  function showPos(root) {
    makePos(root, {
      businesses: arr("Businesses")
        .filter((row) => !scopeControl.value || row.name === scopeControl.value)
        .map((row) => row.name),
      sales: arr("Daily Sales").filter(scope),
      expenses: arr("Expenses").filter(scope),
      menu: arr("Restaurant Menu").filter(scope),
    });
  }

  function pick(values, label) {
    const input = el("select");
    input.append(
      new Option(label, ""),
      ...values.map((value) => new Option(value, value)),
    );
    input.setAttribute("aria-label", label);
    return input;
  }

  function subscriptionsList(root) {
    const filtered = arr("Subscriptions").filter(scope).slice().reverse();
    table(
      root,
      [
        "Tenant",
        "Business",
        "Package",
        "Start",
        "End",
        "Amount",
        "Status",
        "Details",
      ],
      filtered.map((row) => [
        customer(row.customer).name || row.customer,
        row.business,
        row.package,
        row.start,
        subscriptionEnd(row),
        money(row.amount),
        statusPill(
          el,
          active(row)
            ? "Active"
            : row.status === "Deactivated"
              ? "Deactivated"
              : row.start > today()
                ? "Scheduled"
                : "Expired",
        ),
        btn("View tenant", () => profile(customer(row.customer))),
      ]),
    );
  }

  function archivedTenants(root) {
    table(
      root,
      ["Tenant", "Phone", "Archived date", "Reason", "Action"],
      arr("Customers")
        .filter((row) => row.zArchived)
        .map((row) => [
          row.name,
          row.phone,
          row.zArchivedAt?.slice(0, 10),
          row.zArchiveReason,
          btn("Restore", () =>
            save(() => {
              const target = arr("Customers").find(
                (record) => record.id === row.id,
              );
              delete target.zArchived;
              delete target.zArchivedAt;
              delete target.zArchiveReason;
              audit("Tenant restored", row.id);
            }),
          ),
        ]),
    );
  }

  function archiveTenant(tenant) {
    const root = base("Archive tenant");
    root.append(
      el(
        "p",
        "The tenant’s invoices, payments, and subscriptions stay in the workspace.",
      ),
    );
    form(
      root,
      [F("reason", "Reason")],
      (values) =>
        save(() => {
          const row = arr("Customers").find(
            (record) => record.id === tenant.id,
          );
          if (
            !row ||
            arr("Subscriptions").some(
              (sub) =>
                sub.customer === row.id && isActive(sub) && sub.end >= today(),
            )
          ) {
            throw Error(
              "Close active and scheduled subscriptions before archiving this tenant",
            );
          }
          Object.assign(row, {
            zArchived: true,
            zArchivedAt: new Date().toISOString(),
            zArchiveReason: values.reason.trim(),
          });
          audit("Tenant archived", row.id);
        }),
      "Archive tenant",
    );
  }

  function showAccess(root) {
    root.append(
      el("p", "Set staff permissions for each business in Staff Management."),
      btn("Open Staff Management", () => navigate("Staff Management"), true),
    );
  }

  function ownerLedger(root) {
    const chooser = reportPick([
      { label: "All tenants", value: "" },
      ...arr("Customers").map((row) => ({ label: row.name, value: row.id })),
    ]);
    chooser.setAttribute("aria-label", "Ledger tenant");
    const tools = el("div");
    tools.className = "actions";
    const area = el("div");
    root.append(chooser, tools);
    const dates = rangeControls(root, draw);
    root.append(area);
    const rows = () =>
      ledger(db, {
        customer: chooser.value,
        business: scopeControl.value,
      }).filter((row) => dates.match(row.date));
    tools.append(
      btn(
        "Export ledger",
        () => exportXlsx("Customer Ledger", ledgerExport(rows())),
        true,
      ),
    );
    function draw() {
      area.replaceChildren();
      if (!dates.valid()) {
        area.append(el("p", "Choose a valid date range"));
        return;
      }
      renderLedgerTable(area, rows());
    }
    chooser.onchange = draw;
    draw();
  }

  function ledgerExport(rows) {
    return rows.map((row) => ({
      Date: row.date,
      Tenant: row.name,
      Business: row.business,
      Type: row.type,
      Reference: row.reference,
      Debit: row.debit,
      Credit: row.credit,
      Balance: row.balance,
    }));
  }

  function renderLedgerTable(root, rows) {
    table(
      root,
      [
        "Date",
        "Tenant",
        "Business",
        "Type",
        "Reference",
        "Debit",
        "Credit",
        "Balance",
      ],
      rows.map((row) => [
        row.date,
        row.name,
        row.business,
        row.type,
        row.reference,
        row.debit ? money(row.debit) : "—",
        row.credit ? money(row.credit) : "—",
        money(row.balance),
      ]),
    );
  }

  function reportPanel(root) {
    const types = [
      "Invoices",
      "Pending Payments",
      "Received Payments",
      "Customer Ledger",
      "Expenses",
      "Daily Sales",
      "Tenants",
      "Vendors",
      "Pending Action",
      "Change Approval",
      "Deactivation",
    ];
    const controls = el("div");
    controls.className = "actions";
    const type = reportPick(types);
    type.setAttribute("aria-label", "Report type");
    const format = reportPick(["Excel (.xlsx)", "PDF"]);
    format.setAttribute("aria-label", "Report format");
    controls.append(type, format);
    const area = el("div");
    root.append(controls);
    const dates = rangeControls(root, draw);
    root.append(
      btn("Preview report", draw),
      btn(
        "Export report",
        () => {
          if (!dates.valid()) return alert("Choose a valid date range");
          const rows = data();
          if (format.value === "PDF") {
            const result = window.open("", "_blank");
            if (!result) return alert("Allow popups to open the print view");
            result.opener = null;
            result.document.write(
              "<!doctype html><title>" +
                esc(type.value) +
                "</title><style>body{font:13px system-ui;margin:20px}table{border-collapse:collapse;width:100%}td,th{padding:7px;border:1px solid #ddd;text-align:left}</style><h1>Zipyza " +
                esc(type.value) +
                "</h1><p>" +
                esc(dates.label()) +
                "</p>" +
                reportHTML(rows),
            );
            result.document.close();
            result.print();
          } else exportXlsx(type.value, rows);
        },
        true,
      ),
      area,
    );
    function data() {
      const invoices = arr("Invoices").filter(
        (row) => scope(row) && !row.voided,
      );
      switch (type.value) {
        case "Invoices":
        case "Pending Payments":
          return invoices
            .filter(
              (row) =>
                dates.overlap(row.start, row.end) &&
                (type.value !== "Pending Payments" || balance(row) > 0),
            )
            .map((row) => ({
              Invoice: row.number || row.id,
              Tenant: customer(row.customer).name,
              Business: row.business,
              Start: row.start,
              End: row.end,
              Total: Number(row.amount),
              Due: balance(row),
            }));
        case "Received Payments":
          return arr("Payments")
            .filter((row) => paymentScope(row) && dates.match(row.date))
            .map((row) => ({
              Receipt: row.receiptId || row.id,
              Date: row.date,
              Invoice:
                arr("Invoices").find((i) => i.id === row.invoice)?.number ||
                row.invoice ||
                "Advance",
              Tenant: customer(row.customer).name,
              Business: row.business,
              Amount: Number(row.amount),
              Method: row.mode,
              Adjusted: row.adjustedAt,
            }));
        case "Customer Ledger":
          return ledgerExport(
            ledger(db, { business: scopeControl.value }).filter((row) =>
              dates.match(row.date),
            ),
          );
        case "Tenants":
          return arr("Customers")
            .filter(
              (row) =>
                !row.zArchived &&
                dates.match(row.createdAt) &&
                (!scopeControl.value ||
                  arr("Subscriptions").some(
                    (sub) => scope(sub) && sub.customer === row.id,
                  )),
            )
            .map((row) => ({
              ID: row.id,
              Tenant: row.name,
              Room: row.room,
              Phone: row.phone,
            }));
        case "Vendors":
          return arr("Vendors")
            .filter(
              (row) =>
                scope(row) && dates.match(row.activationDate || row.createdAt),
            )
            .map((row) => ({
              Vendor: row.name,
              Business: row.business,
              Category: row.category,
              Contact: row.phone,
              Status: row.status,
            }));
        case "Expenses":
          return arr("Expenses")
            .filter((row) => scope(row) && dates.match(row.date))
            .map((row) => ({
              Date: row.date,
              Business: row.business,
              Category: row.category,
              Bill: row.billNumber,
              Total: Number(row.amount),
              Paid: expensePaid(row),
              Due: Number(row.amount) - expensePaid(row),
            }));
        case "Daily Sales":
          return arr("Daily Sales")
            .filter((row) => scope(row) && dates.match(row.date))
            .map((row) => ({
              Sale: row.date,
              Business: row.business,
              Order: row.type,
              Reference: row.reference,
              Amount: Number(row.amount),
              Status: row.status,
              Collected: row.paidDate || "",
            }));
        case "Deactivation":
          return deactivated()
            .filter((row) => dates.match(row.date))
            .map((row) => ({
              Name: row.name,
              Type: row.type,
              Date: row.date,
              Reason: row.remarks,
            }));
        default: {
          const section =
            type.value === "Pending Action"
              ? "Pending Entries"
              : "Change Requests";
          return arr(section)
            .filter(
              (row) =>
                scope(row) || (row.config?.business && scope(row.config)),
            )
            .filter((row) => dates.match(row.date || row.createdAt))
            .map((row) => ({
              Name: row.name,
              Type: row.type,
              Business: row.config?.business || row.business,
              Date: row.date || row.createdAt,
              Status: row.status,
              Remarks: row.remarks,
            }));
        }
      }
    }
    function draw() {
      area.replaceChildren();
      if (!dates.valid()) {
        area.append(el("p", "Choose a valid date range"));
        return;
      }
      const rows = data();
      const keys = [...new Set(rows.flatMap(Object.keys))];
      area.append(
        el("p", rows.length + (rows.length === 1 ? " record" : " records")),
      );
      if (keys.length)
        table(
          area,
          keys,
          rows.map((row) => keys.map((key) => String(row[key] ?? ""))),
        );
    }
    type.onchange = draw;
    draw();
  }

  async function renderSettings(root, name) {
    try {
      if (name === "Profile") return ownerProfile(root);
      if (name === "Master Management") return masterHome(root);
      if (name === "Invoice Settings") return invoiceSettings(root);
      if (name === "Archived Tenants") return archivedTenants(root);
      if (name === "Access") return showAccess(root);
      if (name === "Accounting") return ownerLedger(root);
      if (name === "Staff Management")
        return renderStaffManagement(root, {
          el,
          btn,
          table,
          api,
          notify: callbacks.notify,
          live: callbacks.mode === "live",
          businesses: arr("Businesses")
            .filter(isActive)
            .map((row) => row.name),
        });
      if (name === "Backups")
        return renderBackup(root, {
          el,
          btn,
          api,
          notify: callbacks.notify,
          refresh: () => navigate(name),
        });
      if (name === "History") {
        const rows = await api("/api/audit");
        if (selectedNav !== name) return;
        table(
          root,
          ["Date", "Actor", "Section", "Action", "Details"],
          rows.map((row) => [
            new Date(row.at).toLocaleString("en-IN", {
              timeZone: "Asia/Kolkata",
            }),
            row.actor,
            row.section,
            row.action,
            btn("View", () => {
              const view = base("Audit record");
              details(view, row);
              view.append(
                el(
                  "pre",
                  JSON.stringify(
                    { before: row.before_data, after: row.after_data },
                    null,
                    2,
                  ),
                ),
              );
            }),
          ]),
        );
      }
      if (name === "Billing") {
        const result = await api("/api/billing");
        if (selectedNav !== name) return;
        root.append(
          el(
            "p",
            result.billedAt
              ? "Last successful run " +
                  new Date(result.billedAt).toLocaleString("en-IN", {
                    timeZone: "Asia/Kolkata",
                  })
              : "Billing is waiting for its first run.",
          ),
          btn(
            "Run automatic billing",
            async () => {
              const run = await api("/api/billing", { body: {} });
              notify(
                run.invoices +
                  " invoices · " +
                  run.transfers +
                  " transfers · " +
                  run.deactivations +
                  " deactivations",
              );
              await navigate(name);
            },
            true,
          ),
          btn("Manual invoice batches", () => navigate("Invoices")),
        );
      }
      if (name === "Account Update") {
        const profile = await api("/api/owner-profile");
        if (selectedNav !== name) return;
        form(
          root,
          [
            F("name", "Owner name", "text", [], profile.name),
            F("phone", "Phone number", "tel", [], profile.phone, false),
          ],
          async (values) => {
            await api("/api/owner-profile", { body: values });
            notify("Owner profile saved");
            await navigate("Profile");
          },
          "Save profile",
        );
      }
      if (name === "Login & Security") {
        const info = await api("/api/account");
        if (selectedNav !== name) return;
        root.append(
          el(
            "p",
            "This session expires " +
              new Date(info.expiresAt).toLocaleString("en-IN", {
                timeZone: "Asia/Kolkata",
              }),
          ),
          btn("Sign out other sessions", async () => {
            const result = await api("/api/account/sessions", {
              method: "DELETE",
            });
            notify(result.ended + " other sessions ended");
          }),
        );
        if (info.mode === "live")
          form(
            root,
            [
              F("current", "Current password", "password"),
              F("password", "New password (12+ characters)", "password"),
            ],
            async (values) => {
              await api("/api/account/password", { body: values });
              notify("Password changed");
              await navigate(name);
            },
            "Update password",
          );
      }
    } catch (error) {
      if (selectedNav === name) root.append(el("p", error.message));
    }
  }

  function renderStaff(root, name, module, result) {
    const refresh = () => navigate(name);
    if (module === "Dashboard")
      return renderStaffOverview(root, {
        el,
        btn,
        values: result.rows[0] || {},
        scope: scopeControl.value,
        navigate,
        modules: staffInfo.modules,
      });
    if (["Tenants", "Pending Payments", "Pending Action"].includes(module))
      return staffPremium(root, module, result, staffInfo, refresh);
    if (module === "Customer Ledger") {
      const filtered = el("div");
      const dates = rangeControls(root, draw);
      root.append(
        filtered,
        btn("Export ledger", () =>
          exportXlsx(
            "Customer Ledger",
            ledgerExport(result.rows.filter((row) => dates.match(row.date))),
          ),
        ),
      );
      function draw() {
        filtered.replaceChildren();
        renderLedgerTable(
          filtered,
          result.rows.filter((row) => dates.match(row.date)),
        );
      }
      draw();
      return;
    }
    if (module === "New Entry") {
      const businesses = staffInfo.businesses.filter(
        (name) =>
          (!scopeControl.value || scopeControl.value === name) &&
          can(staffInfo.plan, name, module, "add"),
      );
      if (businesses.length)
        form(
          root,
          [
            F("business", "Business", "select", businesses, businesses[0]),
            F("name", "Tenant name"),
            F("phone", "Mobile", "tel"),
            F("room", "Room"),
            F(
              "customerType",
              "Customer type",
              "select",
              ["Tenant", "Outside Customer"],
              "Tenant",
            ),
            F(
              "property",
              "Property",
              "select",
              staffInfo.properties || [],
              "",
              false,
            ),
            F("email", "Email", "email", [], "", false),
            F("address", "Address", "text", [], "", false),
            F("remarks", "Remarks", "text", [], "", false),
          ],
          async ({ business, ...values }) => {
            await api("/api/staff/action", {
              body: { module, business, values: { ...values, type: "Tenant" } },
            });
            notify("Tenant entry submitted");
            await refresh();
          },
          "Create entry",
        );
    }
    if (["Expenses", "POS Expenses"].includes(module)) {
      const allowed = (action) =>
        staffInfo.businesses.filter(
          (name) =>
            (!scopeControl.value || scopeControl.value === name) &&
            can(staffInfo.plan, name, module, action),
        );
      const submit = async (business, values, id) => {
        await api("/api/staff/action", {
          body: { module, business, values, id },
        });
        notify("Expense submitted for approval");
        await refresh();
      };
      const create = allowed("add");
      if (create.length)
        expenseForm(root, create, result.vendors || [], submit);
      table(
        root,
        ["Date", "Business", "Bill", "Description", "Total", "Paid", "Details"],
        result.rows.map((row) => [
          row.date,
          row.business,
          row.billNumber,
          row.description,
          money(row.amount),
          money(expensePaid(row)),
          btn("View details", () => {
            const view = base("Expense details");
            expenseDetails(view, row, false);
            if (allowed("edit").includes(row.business))
              view.append(
                btn(
                  "Request edit",
                  () => {
                    const editor = base("Edit expense");
                    expenseForm(
                      editor,
                      [row.business],
                      result.vendors || [],
                      (b, values) => submit(b, values, row.id),
                      row,
                    );
                  },
                  true,
                ),
              );
          }),
        ]),
      );
      return;
    }
    if (module === "POS Daily Sales")
      return makePos(
        root,
        {
          businesses: result.businesses || [],
          sales: result.rows,
          menu: result.menu || [],
          expenses: result.expenses || [],
        },
        staffInfo.plan,
      );
    staffList(
      root,
      module === "POS Menu" ? "Menu" : module,
      result.rows,
      result,
      refresh,
    );
  }

  function refreshSelected() {
    if (!selectedNav) return;
    posBusiness = scopeControl.value;
    menuBusiness = scopeControl.value;
    navigate(selectedNav);
  }

  const closeOnEscape = (event) => {
    if (event.key === "Escape") openMenu(false);
  };
  layout.addEventListener("keydown", closeOnEscape);
  $("back").onclick = () => navigate(selectedNav);
  $("menu").onclick = () => openMenu(true);
  $("shade").onclick = () => openMenu(false);
  scopeControl.onchange = refreshSelected;

  // Retained Zipyza workflows.
  function staffPremium(root, m, data, info, reload) {
    const can = (b, mod, add = false) =>
      (add ? ["add", "full"] : ["edit", "full"]).includes(
        info.plan?.[b]?.[mod],
      );
    const rows = data.rows || [],
      customers = data.customers || [],
      subs = data.subscriptions || [],
      invoices = data.invoices || [],
      payments = data.payments || [],
      packages = data.packages || [];
    const page = (title) => {
      root.replaceChildren(el("h2", title), btn("Back to list", reload));
    };
    async function send(path, body) {
      await api(path, { body });
    }
    function editor(title, fields, submit) {
      page(title);
      const panel = tenantCard(root, title, []);
      const f = form(
        panel,
        fields,
        async (v) => {
          await submit(v);
          notify("Request submitted");
          await reload();
        },
        "Submit for Approval",
      );
      const cancel = [...f.querySelectorAll("button")].find(
        (b) => b.textContent === "Cancel",
      );
      if (cancel) cancel.onclick = reload;
      return f;
    }
    function config(kind, id, b, s = {}) {
      const choices =
        kind === "Activation"
          ? [b]
          : [...new Set(packages.map((p) => p.business))].filter((x) =>
              can(x, "Tenants", kind === "Subscription Add"),
            );
      const f = editor(
        kind === "Activation" ? "Configure subscription" : kind,
        [
          F("business", "Business", "select", choices, b),
          F("package", "Package", "select", [], s.package || ""),
          F(
            "cycleType",
            "Billing Cycle",
            "select",
            ["Calendar Monthly", "Package Days", "Package Months"],
            "Calendar Monthly",
          ),
          F(
            "cycleLength",
            "Package Duration (days or months)",
            "number",
            [],
            "30",
            false,
          ),
          F(
            "amount",
            "Monthly Fee / Total Package Fee",
            "number",
            [],
            s.amount || "",
          ),
          F("start", "Start / Effective Date", "date", [], s.start || today()),
          F("end", "End Date", "date", [], s.end || today()),
          F(
            "renewal",
            "Auto Renewal",
            "select",
            ["No", "Yes"],
            s.renewal || "No",
          ),
          F(
            "billingMode",
            "Invoice Mode",
            "select",
            ["Manual", "Auto"],
            s.billingMode || "Manual",
          ),
          F("remarks", "Remarks", "text", [], s.remarks || "", false),
          ...(kind === "Activation" ? [] : [F("reason", "Reason for Change")]),
        ],
        (v) => send("/api/staff/request", { kind, id, business: b, values: v }),
      );
      const bs = f.elements.business,
        ps = f.elements.package;
      function refresh() {
        ps.replaceChildren(
          new Option("Select…", ""),
          ...packages
            .filter((p) => p.business === bs.value)
            .map((p) => new Option(p.name, p.name)),
        );
        ps.value = s.package || "";
      }
      bs.onchange = refresh;
      refresh();
      ps.onchange = () => {
        const p = packages.find(
          (p) => p.business === bs.value && p.name === ps.value,
        );
        if (p) f.elements.amount.value = p.amount;
      };
    }
    if (m === "Pending Payments") {
      table(
        root,
        [
          "Customer",
          "Room",
          "Business",
          "Package",
          "Invoice Period",
          "Invoice Amount",
          "Pending",
          "Action",
        ],
        rows.map((i) => {
          const c = customers.find((c) => c.id === i.customer) || {};
          return [
            c.name || i.customer,
            c.room,
            i.business,
            i.package,
            i.start + " – " + i.end,
            money(i.amount),
            money(i.pending),
            (data.requests || []).some(
              (r) => r.type === "Payment Verification" && r.record === i.id,
            )
              ? "Awaiting owner approval"
              : can(i.business, m, true)
                ? btn(
                    "Mark Payment",
                    () => {
                      let file;
                      const f = editor(
                        "Payment Verification",
                        [
                          F(
                            "amount",
                            "Received Amount",
                            "number",
                            [],
                            i.pending,
                          ),
                          D("date", "Payment Date"),
                          F("mode", "Payment Mode", "select", [
                            "Cash",
                            "UPI",
                            "Bank Transfer",
                            "Other",
                          ]),
                          F("reference", "Reference", "text", [], "", false),
                          F("remarks", "Remarks", "text", [], "", false),
                        ],
                        async (v) => {
                          let proof = "";
                          if (file.files[0]) {
                            const x = file.files[0];
                            if (
                              x.size > 100000 ||
                              ![
                                "image/png",
                                "image/jpeg",
                                "image/webp",
                              ].includes(x.type)
                            )
                              throw Error(
                                "Choose PNG, JPEG or WebP under 100 KB",
                              );
                            proof = await new Promise((resolve, reject) => {
                              const r = new FileReader();
                              r.onload = () => resolve(r.result);
                              r.onerror = reject;
                              r.readAsDataURL(x);
                            });
                          }
                          await send("/api/staff/action", {
                            module: m,
                            business: i.business,
                            values: { ...v, invoice: i.id, proof },
                          });
                        },
                      );
                      const card = tenantCard(root, c.name || i.customer, [
                        ["Business", i.business],
                        ["Invoice", i.id],
                        ["Pending", money(i.pending)],
                      ]);
                      root.insertBefore(card, f.parentElement);
                      const l = el(
                        "label",
                        "Payment screenshot (optional, max 100 KB)",
                      );
                      file = el("input");
                      file.type = "file";
                      file.accept = "image/png,image/jpeg,image/webp";
                      l.append(file);
                      f.insertBefore(l, f.lastElementChild);
                    },
                    true,
                  )
                : "View only",
          ];
        }),
      );
      return;
    }
    if (m === "Pending Action") {
      table(
        root,
        ["Name", "Room", "Business", "Status", "Action"],
        rows.map((r) => [
          r.name,
          r.room,
          r.business,
          r.status,
          btn("View Details", () => {
            page("View Details");
            pendingCard(root, r);
            if (
              r.status === "Configuration Pending" &&
              (can(r.business, m) || can(r.business, m, true))
            )
              root.append(
                btn(
                  "Configure & Submit",
                  () => config("Activation", r.id, r.business),
                  true,
                ),
              );
          }),
        ]),
      );
      return;
    }
    table(
      root,
      ["Customer ID", "Room", "Name", "Mobile", "Business", "Action"],
      rows.map((r) => {
        const c = customers.find((x) => x.id === r.id) || r;
        const ss = subs.filter((s) => s.customer === c.id),
          bs = [
            ...new Set(
              [...ss, ...invoices.filter((i) => i.customer === c.id)].map(
                (x) => x.business,
              ),
            ),
          ];
        return [
          c.id,
          c.room,
          c.name,
          c.phone,
          bs.join(", "),
          btn("View Details", () => {
            page("Tenant Profile");
            const card = tenantCard(root, c.name, [
              ["Customer ID", c.id],
              ["Room", c.room],
              ["Mobile", c.phone],
              ["Email", c.email],
              ["Address", c.address],
              ["Property", c.property],
              ["Customer Type", c.type || c.customerType],
            ]);
            const edit = bs.find((b) => can(b, "Tenants")),
              add = bs.find((b) => can(b, "Tenants", true));
            if (edit)
              card.append(
                btn(
                  "Edit Details",
                  () =>
                    editor(
                      "Edit Tenant",
                      [
                        ...[
                          "name",
                          "room",
                          "phone",
                          "email",
                          "address",
                          "property",
                          "remarks",
                        ].map((k) =>
                          F(
                            k,
                            {
                              name: "Full Name",
                              room: "Room Number",
                              phone: "Mobile Number",
                              email: "Email",
                              address: "Address",
                              property: "Property",
                              remarks: "Remarks",
                            }[k],
                            "text",
                            [],
                            c[k] || "",
                            ["name", "room", "phone"].includes(k),
                          ),
                        ),
                        F(
                          "type",
                          "Customer Type",
                          "select",
                          ["Tenant", "Outside Customer"],
                          c.type || c.customerType || "Tenant",
                        ),
                        F("reason", "Reason"),
                      ],
                      (v) =>
                        send("/api/staff/request", {
                          kind: "Tenant Edit",
                          id: c.id,
                          business: edit,
                          values: v,
                        }),
                    ),
                  true,
                ),
              );
            if (add)
              card.append(
                btn(
                  "Add Subscription",
                  () => config("Subscription Add", c.id, add),
                  true,
                ),
              );
            for (const s of ss) {
              const p = tenantCard(root, "Subscription — " + s.business, [
                ["Package", s.package],
                ["Monthly Fee", money(s.amount)],
                ["Start", s.start],
                ["End Date", subscriptionEnd(s)],
                ["Status", s.status],
                ["Auto Renewal", s.renewal],
                ["Invoice Mode", s.billingMode],
              ]);
              if (s.status !== "Deactivated" && !s.deactivationDate) {
                if (can(s.business, "Tenants"))
                  p.append(
                    btn(
                      "Edit Subscription",
                      () => config("Subscription Edit", s.id, s.business, s),
                      true,
                    ),
                  );
                if (
                  can(s.business, "Tenants") ||
                  can(s.business, "Deactivation")
                )
                  p.append(
                    btn("Request Deactivation", () =>
                      editor(
                        "Deactivation Request",
                        [D("date", "Effective Date"), F("reason", "Reason")],
                        (v) =>
                          send("/api/staff/request", {
                            kind: "Subscription",
                            id: s.id,
                            business: s.business,
                            values: v,
                          }),
                      ),
                    ),
                  );
              }
            }
            root.append(el("h3", "Invoice Ledger"));
            table(
              root,
              ["Business", "Period", "Amount", "Status"],
              invoices
                .filter((i) => i.customer === c.id)
                .map((i) => [
                  i.business,
                  i.start + " – " + i.end,
                  money(i.amount),
                  i.status,
                ]),
            );
            root.append(el("h3", "Payment Ledger"));
            table(
              root,
              ["Date", "Business", "Amount", "Mode"],
              payments
                .filter((p) => p.customer === c.id)
                .map((p) => [p.date, p.business, money(p.amount), p.mode]),
            );
          }),
        ];
      }),
    );
  }

  const esc = (x) =>
    String(x ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const el = (tag, txt) => {
    let e = document.createElement(tag);
    if (txt !== undefined) e.textContent = txt;
    return e;
  };

  function btn(label, fn, primary = false) {
    let b = el("button", label);
    b.type = "button";
    if (primary) b.className = "primary";
    b.onclick = async () => {
      try {
        await fn();
      } catch (error) {
        if (!abort.signal.aborted) alert(error.message);
      }
    };
    return b;
  }
  function paymentTotal(root, name, total) {
    const pending = name === "Pending Payments",
      badge = el(
        "span",
        (pending ? "Total Pending: " : "Total Received: ") +
          money(round(total)),
      );
    Object.assign(badge.style, {
      display: "inline-block",
      marginLeft: "10px",
      padding: "3px 8px",
      fontSize: "12px",
      fontWeight: "600",
      background: pending ? "#fff0e2" : "#eaf6ed",
      color: pending ? "#b65300" : "#237a39",
      border: "1px solid " + (pending ? "#edb878" : "#a6d4af"),
      borderRadius: "4px",
      verticalAlign: "middle",
    });
    root.querySelector("h2").append(badge);
  }

  function field(
    name,
    label,
    type = "text",
    opts = [],
    value = "",
    required = true,
  ) {
    return { name, label, type, opts, value, required };
  }
  const F = field,
    B = () =>
      F(
        "business",
        "Business",
        "select",
        arr("Businesses")
          .filter(masterActive)
          .map((x) => x.name),
      ),
    D = (n, l) => F(n, l, "date", [], today()),
    N = (n, l) => F(n, l, "number");
  function form(root, fields, submit, label = "Save") {
    let f = el("form"),
      g = el("div");
    g.className = "fields";
    for (let x of fields) {
      let l = el("label", x.label),
        i = el(x.type === "select" ? "select" : "input");
      i.name = x.name;
      if (x.type === "select") {
        i.add(new Option("Select…", ""));
        for (let o of x.opts)
          i.add(
            new Option(
              typeof o === "string" ? o : o.label,
              typeof o === "string" ? o : o.value,
            ),
          );
      } else {
        i.type = x.type;
        if (x.type === "number") {
          i.min = "0";
          i.step = "0.01";
        }
      }
      i.required = x.required;
      i.value = x.value ?? "";
      l.append(i);
      if (x.name === "category" && x.type === "text" && current !== "Home") {
        const dl = el("datalist");
        dl.id = "cat-" + uid();
        i.setAttribute("list", dl.id);
        for (const n of new Set(
          (db["Master Categories"] || [])
            .filter(masterActive)
            .map((c) => c.name),
        ))
          dl.append(new Option(n, n));
        l.append(dl);
      }
      g.append(l);
    }
    f.append(g);
    let a = el("div");
    a.className = "actions";
    let b = el("button", label);
    b.className = "primary";
    b.type = "submit";
    a.append(
      b,
      btn("Cancel", () =>
        identity.owner ? show(subpage) : navigate(selectedNav),
      ),
    );
    f.append(a);
    const renewal = f.elements.namedItem("renewal"),
      end = f.elements.namedItem("end");
    if (renewal && end) {
      const sync = () => {
        const cycle = f.elements.namedItem("cycleType"),
          fixed = cycle && cycle.value !== "Calendar Monthly";
        const open = renewal.value === "Yes";
        end.required = !open && !fixed;
        end.disabled = open || fixed;
        end.parentElement.firstChild.textContent = open
          ? "End Date — Until Deactivation"
          : "End Date";
        if (open || fixed) end.value = "";
      };
      renewal.addEventListener("change", sync);
      f.elements.namedItem("cycleType")?.addEventListener("change", sync);
      sync();
    }
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (b.disabled) return;
      b.disabled = true;
      const v = Object.fromEntries(new FormData(f));
      if (renewal && end && v.renewal === "Yes") v.end = "9999-12-31";
      try {
        Object.assign(v, membershipConfig(v));
        await submit(v);
      } catch (e) {
        if (!abort.signal.aborted) alert(e.message);
      } finally {
        b.disabled = false;
      }
    };
    root.append(f);
    return f;
  }
  function table(root, heads, rows, freeze = false) {
    let wrap = el("div");
    wrap.className = "scroll";
    let t = el("table");
    if (freeze) t.className = "freeze";
    let h = el("thead"),
      tr = el("tr");
    heads.forEach((x) => tr.append(el("th", x)));
    h.append(tr);
    t.append(h);
    let body = el("tbody");
    for (let row of rows) {
      let r = el("tr");
      for (let v of row) {
        let td = el("td");
        td.append(
          v instanceof Node ? v : document.createTextNode(String(v ?? "")),
        );
        r.append(td);
      }
      body.append(r);
    }
    t.append(body);
    wrap.append(t);
    root.append(wrap);
    if (!rows.length) root.append(el("p", "No records"));
  }
  function details(root, r) {
    let g = el("div");
    g.className = "fields";
    for (let [k, v] of Object.entries(r)) {
      if (typeof v === "object") continue;
      let l = el("div");
      l.append(el("small", k), el("p", String(v ?? "")));
      g.append(l);
    }
    root.append(g);
  }
  const types = {
    Category: "Master Categories",
    Business: "Businesses",
    Vendor: "Vendors",
    Tenant: "Customers",
    Item: "Restaurant Menu",
    Package: "Packages",
    Property: "Properties",
  };
  function duplicateEntry(r, includePending = false) {
    const norm = (v) =>
      String(v ?? "")
        .trim()
        .toLowerCase();
    const same = (x) =>
      norm(x.name) === norm(r.name) &&
      (!r.business || norm(x.business) === norm(r.business)) &&
      (r.type !== "Category" || norm(x.category) === norm(r.category));
    return (
      r.type !== "Tenant" &&
      (arr(types[r.type]).some(same) ||
        (includePending &&
          arr("Pending Entries").some(
            (x) => x.id !== r.id && x.type === r.type && same(x),
          )))
    );
  }
  function pendingDelete(r) {
    const root = base("Delete Pending Entry");
    pendingCard(root, r);
    form(
      root,
      [F("reason", "Reason for deletion")],
      (v) =>
        save(() => {
          const target = arr("Pending Entries").find((x) => x.id === r.id);
          if (
            !target ||
            !["Configuration Pending", "Awaiting Approval"].includes(
              target.status,
            )
          )
            throw Error("Pending entry unavailable");
          if (!v.reason.trim()) throw Error("Reason required");
          if (
            arr("Change Requests").some(
              (x) =>
                x.record === r.id &&
                ["Pending", "Scheduled"].includes(x.status),
            )
          )
            throw Error("Request already pending");
          arr("Change Requests").push({
            id: uid(),
            record: r.id,
            name: r.name,
            business: r.business || "",
            type: "Pending Entry Delete",
            date: today(),
            remarks: v.reason.trim(),
            status: "Pending",
            requestedBy: "Owner",
          });
          audit("Pending entry deletion requested", r.id);
        }),
      "Submit Delete Request",
    );
  }
  function pendingEdit(r) {
    const root = base("Edit Pending Entry");
    if (r.status !== "Configuration Pending") {
      root.append(
        el(
          "p",
          "Return the activation request for correction in Change Approval before editing.",
        ),
      );
      return;
    }
    const fs =
      r.type === "Tenant"
        ? [
            F("name", "Full Name", "text", [], r.name),
            F("phone", "Mobile Number", "tel", [], r.phone),
            F("room", "Room Number", "text", [], r.room),
            F("email", "Email", "email", [], r.email || "", false),
            F("address", "Address", "text", [], r.address || "", false),
            F(
              "property",
              "Property",
              "select",
              arr("Properties")
                .filter(masterActive)
                .map((x) => x.name),
              r.property || "",
              false,
            ),
            F(
              "customerType",
              "Customer Type",
              "select",
              ["Tenant", "Outside Customer"],
              r.customerType || "Tenant",
            ),
            F("remarks", "Remarks", "text", [], r.remarks || "", false),
          ]
        : masterKinds.includes(r.type)
          ? masterFields(r.type, r)
          : [
              F("name", "Name", "text", [], r.name),
              F("remarks", "Remarks", "text", [], r.remarks || "", false),
            ];
    form(
      root,
      fs,
      (v) =>
        save(() => {
          const t = arr("Pending Entries").find((x) => x.id === r.id);
          if (
            !t ||
            t.status !== "Configuration Pending" ||
            arr("Change Requests").some(
              (x) =>
                x.record === t.id &&
                ["Pending", "Scheduled"].includes(x.status),
            )
          )
            throw Error("Resolve active approval before editing");
          if (masterKinds.includes(t.type)) masterValidate(t.type, v, t.id);
          if (t.type === "Package") {
            v.amount = Number(v.amount);
            v.days = Number(v.days);
          }
          if (t.type === "Tenant" && !/^\d{10}$/.test(v.phone))
            throw Error("Enter a 10 digit mobile number");
          const before = structuredClone(t);
          Object.assign(t, v);
          audit("Pending entry corrected", t.id);
          const h = arr("History").at(-1);
          h.beforeEntry = before;
          h.entrySnapshot = structuredClone(t);
        }),
      "Save Correction",
    );
  }
  function pendingCard(root, r) {
    const labels = {
      name: "Name",
      type: "Entry Type",
      business: "Business",
      category: "Category",
      services: "Included Services",
      days: "Duration (days)",
      amount: "Amount",
      phone: "Mobile Number",
      email: "Email",
      address: "Address",
      room: "Room Number",
      property: "Property",
      customerType: "Customer Type",
      unit: "Unit",
      remarks: "Remarks",
      createdAt: "Request Date",
      status: "Status",
      activationDate: "Activation Date",
      package: "Package",
      start: "Start Date",
      end: "End Date",
      renewal: "Auto Renewal",
      billingMode: "Invoice Mode",
    };
    const fields = (o) =>
      Object.entries(labels)
        .filter(([k]) => o[k] !== undefined && o[k] !== "")
        .map(([k, l]) => [l, k === "amount" ? money(o[k]) : o[k]]);
    tenantCard(root, r.name || "Pending Entry", fields(r));
    if (r.config) tenantCard(root, "Activation Details", fields(r.config));
  }
  function entry(root) {
    let s = el("select");
    s.add(new Option("Select Entry Type", ""));
    ["Tenant"].forEach((t) => s.add(new Option("New " + t, t)));
    const fixed = el("div");
    Object.assign(fixed.style, {
      position: "sticky",
      top: "-12px",
      zIndex: "5",
      background: "#fff",
      padding: "12px 0",
      borderBottom: "1px solid #ddd",
    });
    fixed.append(root.querySelector("h2"), s);
    root.append(fixed);
    let area = el("div");
    root.append(area);
    const history = el("section");
    root.append(history);
    drawEntryHistory();
    s.onchange = () => {
      area.replaceChildren();
      let t = s.value;
      if (!t) return;
      let fs = [F("name", t + " Name")];
      if (["Business", "Vendor", "Tenant", "Property"].includes(t))
        fs.push(
          F("phone", "Mobile Number", "tel", [], "", t === "Tenant"),
          F("email", "Email", "email", [], "", false),
          F("address", "Address", "text", [], "", false),
        );
      if (t === "Tenant")
        fs.push(
          F("room", "Room Number"),
          F(
            "property",
            "Registered Property",
            "select",
            arr("Properties")
              .filter(masterActive)
              .map((x) => x.name),
            "",
            false,
          ),
          F(
            "customerType",
            "Customer Type",
            "select",
            ["Tenant", "Outside Customer"],
            "Tenant",
          ),
        );
      if (t === "Vendor" || t === "Business" || t === "Property")
        fs.push(F("category", t + " Type"));
      if (t === "Item" || t === "Package")
        fs.push(B(), F("category", "Category"), N("amount", "Price (₹)"));
      if (t === "Package")
        fs.push(
          F("services", "Included Services (manual)"),
          N("days", "Duration in days"),
        );
      if (t === "Item") fs.push(F("unit", "Unit"));
      fs.push(F("remarks", "Remarks", "text", [], "", false));
      form(
        area,
        fs,
        (v) =>
          save(() => {
            if (t === "Tenant" && !/^\d{10}$/.test(v.phone))
              throw Error("Enter 10 digit mobile");
            if (duplicateEntry({ ...v, type: t }, true))
              throw Error(
                "Name already exists for this business or is awaiting approval",
              );
            const record = {
              ...v,
              id: uid(),
              type: t,
              status: "Configuration Pending",
              createdAt: today(),
              createdBy: "Owner",
            };
            record.entrySourceId = record.id;
            arr("Pending Entries").push(record);
            audit("Entry created", record.id);
            arr("History").at(-1).entrySnapshot = structuredClone(record);
          }),
        "Create Entry",
      );
    };
  }
  function drawEntryHistory() {
    const root = $("cards"),
      host = root.lastElementChild,
      selected = $("business").value;
    const title = el("h3", "Entry Creation History"),
      search = el("input"),
      notice = el("p"),
      results = el("div");
    search.placeholder = "Search name, business or creator";
    search.setAttribute("aria-label", "Search entry history");
    Object.assign(search.style, {
      width: "100%",
      maxWidth: "380px",
      marginBottom: "8px",
    });
    host.append(title, search, notice, results);
    const records = new Map(),
      events = arr("History"),
      pending = arr("Pending Entries");
    const add = (r, creator, status, key = r.id) => {
      if (!r || !key) return;
      records.set(key, {
        id: key,
        name: r.name || "—",
        type: r.type || "—",
        business:
          r.config?.business ||
          r.business ||
          (r.type === "Business" ? r.name : ""),
        date: r.createdAt || "",
        creator: creator || r.createdBy || "Not Recorded",
        status: status || r.status || "Not Recorded",
      });
    };
    for (const h of events) {
      if (h.action === "Entry created" && h.entrySnapshot)
        add(h.entrySnapshot, h.actor, "Not Recorded");
    }
    for (const r of pending)
      add(r, r.createdBy || records.get(r.id)?.creator, r.status || "Pending");
    for (const r of arr("Change Requests"))
      if (r.type === "Pending Entry Delete" && r.deletedEntry)
        add(
          r.deletedEntry,
          r.deletedEntry.createdBy || records.get(r.record)?.creator,
          "Deleted",
          r.record,
        );
    function status(id) {
      if (pending.some((p) => p.id === id)) return;
      const h = events
        .filter(
          (x) =>
            x.record === id &&
            ["Approved", "Pending entry removed"].includes(x.action),
        )
        .at(-1);
      if (h && records.has(id))
        records.get(id).status =
          h.action === "Approved" ? "Approved" : "Deleted";
    }
    for (const id of records.keys()) status(id);
    // Older activated entries retain creation dates but not necessarily a reliable creator.
    for (const [type, section] of Object.entries(types))
      for (const r of arr(section))
        if (r.createdAt) {
          const exists = r.entrySourceId && records.has(r.entrySourceId);
          if (!exists)
            add(
              { ...r, type },
              r.createdBy,
              "Approved",
              "legacy:" + section + ":" + r.id,
            );
        }
    function renderHistory() {
      results.replaceChildren();
      const q = search.value.trim().toLowerCase();
      const rows = [...records.values()]
        .filter(
          (r) =>
            (!selected || r.business === selected) &&
            (!q ||
              [r.name, r.type, r.business, r.creator, r.status].some((v) =>
                String(v).toLowerCase().includes(q),
              )),
        )
        .sort((a, b) => String(b.date).localeCompare(String(a.date)));
      table(
        results,
        ["Date", "Entry Type", "Name", "Business", "Created By", "Status"],
        rows.map((r) => [
          r.date ? String(r.date).slice(0, 10) : "—",
          r.type,
          r.name,
          r.business || "Not Recorded",
          r.creator,
          r.status,
        ]),
      );
    }
    search.oninput = renderHistory;
    renderHistory();
    notice.textContent = "Loading recorded staff creation history…";
    notice.className = "notice";
    api("/api/audit")
      .then((logs) => {
        if (!host.isConnected) return;
        for (const h of logs) {
          if (
            h.section !== "Pending Entries" ||
            h.before_data ||
            !h.after_data?.id
          )
            continue;
          const r = h.after_data,
            existing = records.get(r.id);
          if (existing) {
            existing.creator = h.actor || existing.creator;
            continue;
          }
          add(r, h.actor, "Not Recorded");
          status(r.id);
        }
        notice.textContent =
          "Older records without a recorded creator or approval link are marked Not Recorded. Staff audit is limited to the latest 1,000 audit events.";
        renderHistory();
      })
      .catch(() => {
        if (host.isConnected)
          notice.textContent =
            "Staff audit unavailable. Showing saved workspace history only.";
      });
  }
  function activatePending(r) {
    if (
      arr("Change Requests").some(
        (x) =>
          x.record === r.id &&
          x.type === "Pending Entry Delete" &&
          x.status === "Pending",
      )
    )
      throw Error("Resolve pending deletion request first");
    let c = { ...(r.config || {}), ...membershipConfig(r.config || {}) },
      target = types[r.type];
    if (!target) throw Error("Unknown type");
    if (r.type === "Tenant") {
      if (
        !arr("Businesses").some(
          (b) => b.name === c.business && masterActive(b),
        ) ||
        !arr("Packages").some(
          (p) =>
            p.business === c.business &&
            p.name === c.package &&
            masterActive(p),
        ) ||
        (r.property &&
          !arr("Properties").some(
            (p) => p.name === r.property && masterActive(p),
          ))
      )
        throw Error("Business, package or property unavailable");
      let customer = arr("Customers").find((x) => x.phone === r.phone);
      if (!customer) {
        let n =
          Math.max(
            Number(db.customerSequence) || 0,
            ...arr("Customers").map(
              (x) => Number(String(x.id).replace(/^ZPY/, "")) || 0,
            ),
          ) + 1;
        db.customerSequence = n;
        customer = {
          ...r,
          id: "ZPY" + String(n).padStart(6, "0"),
          type: r.customerType,
        };
        delete customer.config;
        delete customer.status;
        arr("Customers").push(customer);
      }
      if (
        arr("Subscriptions").some(
          (s) =>
            s.customer === customer.id &&
            s.business === c.business &&
            s.status !== "Deactivated" &&
            s.start <= c.end &&
            s.end >= c.start,
        )
      )
        throw Error("Overlapping subscription");
      arr("Subscriptions").push({
        ...c,
        id: uid(),
        customer: customer.id,
        amount: Number(c.amount),
        status: "Active",
        billing:
          c.cycleType && c.cycleType !== "Calendar Monthly"
            ? "Package"
            : "Monthly",
      });
    } else {
      if (
        ["Package", "Vendor", "Category"].includes(r.type) &&
        !arr("Businesses").some(
          (b) => b.name === (c.business || r.business) && masterActive(b),
        )
      )
        throw Error("Business unavailable");
      if (duplicateEntry({ ...r, ...c }))
        throw Error(
          "Name already exists in this business. Submit a Delete Request for this pending entry.",
        );
      arr(target).push({ ...r, ...c, id: uid(), status: "Active" });
    }
    db["Pending Entries"] = arr("Pending Entries").filter((x) => x.id !== r.id);
    audit("Approved", r.id);
  }
  function review(r) {
    let root = base("View Details");
    pendingCard(root, r);
    root.append(
      btn("Edit", () => pendingEdit(r)),
      btn("Delete Request", () => pendingDelete(r)),
    );
    if (r.status === "Awaiting Approval") {
      root.append(
        btn(
          "Open Change Approval",
          () => navigateFresh("Change Approval"),
          true,
        ),
      );
      return;
    }
    let fs =
      r.type === "Tenant"
        ? [
            B(),
            F(
              "package",
              "Package",
              "select",
              arr("Packages")
                .filter(masterActive)
                .map((x) => ({
                  label: x.business + " / " + x.name,
                  value: x.id,
                })),
            ),
            F(
              "cycleType",
              "Billing Cycle",
              "select",
              ["Calendar Monthly", "Package Days", "Package Months"],
              "Calendar Monthly",
            ),
            F(
              "cycleLength",
              "Package Duration (days or months)",
              "number",
              [],
              "30",
              false,
            ),
            N("amount", "Monthly Fee / Total Package Fee"),
            D("start", "Start Date"),
            D("end", "End Date"),
            F("renewal", "Auto Renewal", "select", ["No", "Yes"], "No"),
            F(
              "billingMode",
              "Invoice Mode",
              "select",
              ["Manual", "Auto"],
              "Manual",
            ),
          ]
        : [
            D("activationDate", "Activation Date"),
            ...(r.type === "Vendor" && !r.business ? [B()] : []),
          ];
    form(
      root,
      fs,
      (v) =>
        save(() => {
          if (r.type === "Tenant") {
            let p = arr("Packages").find((x) => x.id === v.package);
            if (
              !p ||
              !masterActive(p) ||
              p.business !== v.business ||
              v.end < v.start ||
              Number(v.amount) <= 0
            )
              throw Error("Check package, business, fee and dates");
            v.package = p.name;
          }
          const target = arr("Pending Entries").find(
            (x) => x.id === r.id && x.status === "Configuration Pending",
          );
          if (!target) throw Error("Entry already submitted or unavailable");
          target.config = v;
          target.status = "Awaiting Approval";
          audit("Submitted for approval", target.id);
        }),
      "Submit for Approval",
    );
  }
  function tenantCard(root, title, fields) {
    const card = el("section");
    Object.assign(card.style, {
      border: "1px solid #e1e4e8",
      borderRadius: "9px",
      padding: "14px",
      margin: "12px 0",
      background: "#fff",
    });
    const h = el("h3", title);
    Object.assign(h.style, {
      margin: "0 0 12px",
      color: "#b65300",
      borderBottom: "1px solid #eee",
      paddingBottom: "8px",
    });
    card.append(h);
    const grid = el("div");
    grid.className = "fields";
    for (const [label, value] of fields) {
      const item = el("div"),
        caption = el("small", label),
        text = el("div", String(value ?? "") || "—");
      Object.assign(caption.style, { color: "#666", fontSize: "11px" });
      Object.assign(text.style, {
        fontWeight: "600",
        marginTop: "5px",
        overflowWrap: "anywhere",
      });
      item.append(caption, text);
      grid.append(item);
    }
    card.append(grid);
    root.append(card);
    return card;
  }
  const tenantLabels = {
    name: "Full Name",
    room: "Room Number",
    phone: "Mobile Number",
    email: "Email Address",
    address: "Address",
    property: "Registered Property",
    type: "Customer Type",
    remarks: "Remarks",
    business: "Business",
    package: "Package",
    amount: "Monthly Fee",
    start: "Start Date",
    end: "End Date",
    renewal: "Auto Renewal",
  };
  function editTenant(c, s) {
    if (s && s.deactivationDate)
      return alert("Subscription has an approved deactivation");
    const target = s || c,
      kind = s ? "Subscription Edit" : "Tenant Edit",
      root = base("Edit Details");
    const fields = s
      ? [
          F("business", "Business", "select", biz(), s.business),
          F(
            "package",
            "Package",
            "select",
            [...new Set([s.package, ...arr("Packages").map((p) => p.name)])],
            s.package,
          ),
          F("amount", "Monthly Fee", "number", [], s.amount),
          F("start", "Start / Effective Transfer Date", "date", [], s.start),
          F("end", "End Date", "date", [], s.end),
          F(
            "renewal",
            "Auto Renewal",
            "select",
            ["No", "Yes"],
            s.renewal || "No",
          ),
          F(
            "billingMode",
            "Invoice Mode",
            "select",
            ["Manual", "Auto"],
            s.billingMode || "Manual",
          ),
          F("remarks", "Remarks", "text", [], s.remarks || "", false),
        ]
      : [
          F("name", "Full Name", "text", [], c.name),
          F("room", "Room Number", "text", [], c.room),
          F("phone", "Mobile Number", "tel", [], c.phone),
          F("email", "Email", "email", [], c.email || "", false),
          F("address", "Address", "text", [], c.address || "", false),
          F(
            "property",
            "Property",
            "select",
            [
              ...new Set(
                [c.property, ...arr("Properties").map((p) => p.name)].filter(
                  Boolean,
                ),
              ),
            ],
            c.property || "",
            false,
          ),
          F(
            "type",
            "Customer Type",
            "select",
            ["Tenant", "Outside Customer"],
            c.type || "Tenant",
          ),
          F("remarks", "Remarks", "text", [], c.remarks || "", false),
        ];
    const editForm = form(
      root,
      [...fields, F("reason", "Reason for Change")],
      (v) =>
        save(() => {
          const reason = v.reason;
          delete v.reason;
          if (s) {
            v.amount = Number(v.amount);
            if (v.business !== s.business) {
              const ends = arr("Invoices")
                .filter(
                  (i) =>
                    i.subscription === s.id &&
                    i.end >= v.start &&
                    validBillDate(i.end),
                )
                .map((i) => i.end)
                .sort();
              const last = ends.at(-1);
              if (last && last > v.end) {
                if (
                  !confirm(
                    "Existing invoice covers through " +
                      last +
                      ". Extend destination subscription end date to " +
                      last +
                      " and preserve all billed amounts?",
                  )
                )
                  throw Error(
                    "Transfer cancelled; choose an end date covering existing invoices",
                  );
                v.end = last;
              }
            }
          }
          const changes = Object.keys(v)
            .filter((k) => String(target[k] ?? "") !== String(v[k]))
            .map((k) => ({ field: k, old: target[k] ?? "", next: v[k] }));
          if (!changes.length) throw Error("No changes");
          if (
            arr("Change Requests").some(
              (r) =>
                r.record === target.id &&
                ["Pending", "Scheduled", "Transfer Blocked"].includes(r.status),
            )
          )
            throw Error("A request is already pending");
          const r = {
            id: uid(),
            record: target.id,
            customer: c.id,
            name: c.name,
            type: kind,
            business: s?.business || "",
            date: today(),
            remarks: reason,
            status: "Pending",
            requestedBy: "Owner",
            changes,
          };
          validateTenantChange(r, target);
          arr("Change Requests").push(r);
          audit("Edit requested", target.id);
        }),
      "Submit Change Request",
    );
    if (s) {
      bindBusinessPackages(editForm, s.package);
      const hint = el(
        "p",
        "For a business transfer, Start Date is the effective transfer date. Past dates are allowed within the original subscription. Existing billed amounts and payments will be allocated by billing days; review before approval.",
      );
      root.insertBefore(hint, editForm);
      Object.assign(hint.style, {
        background: "#fff4e8",
        padding: "12px",
        borderRadius: "8px",
      });
      const panel = el("section");
      Object.assign(panel.style, {
        border: "1px solid #e1e4e8",
        borderRadius: "9px",
        padding: "14px",
        background: "#fff",
      });
      root.insertBefore(panel, editForm);
      panel.append(editForm);
      tenantCard(root, "Current Subscription", [
        ["Customer", c.name],
        ["Business", s.business],
        ["Package", s.package],
        [
          "Current period",
          s.start +
            " to " +
            (s.end === "9999-12-31" ? "Until Deactivation" : s.end),
        ],
      ]);
    }
  }
  function bindBusinessPackages(f, initial = "") {
    const b = f.elements.namedItem("business"),
      p = f.elements.namedItem("package");
    function refresh(keep) {
      const old = keep ? p.value || initial : "";
      p.replaceChildren(new Option("Select…", ""));
      for (const name of new Set(
        arr("Packages")
          .filter(
            (x) =>
              (masterActive(x) || (keep && x.name === initial)) &&
              x.business === b.value,
          )
          .map((x) => x.name),
      ))
        p.add(new Option(name, name));
      p.value = old;
      if (!p.value) p.value = "";
    }
    refresh(true);
    b.addEventListener("change", () => refresh(false));
  }
  function validateNewSubscription(c, v) {
    v = { ...v, ...membershipConfig(v) };
    if (
      !v ||
      !biz().includes(v.business) ||
      !arr("Businesses").some(
        (b) => b.name === v.business && masterActive(b),
      ) ||
      !arr("Packages").some(
        (p) =>
          masterActive(p) && p.business === v.business && p.name === v.package,
      ) ||
      !validBillDate(v.start) ||
      !validBillDate(v.end) ||
      v.start > v.end ||
      !Number.isFinite(Number(v.amount)) ||
      Number(v.amount) <= 0 ||
      !["Manual", "Auto"].includes(v.billingMode) ||
      !["Yes", "No"].includes(v.renewal)
    )
      throw Error("Check business, package, fee and dates");
    if (
      arr("Subscriptions").some(
        (s) =>
          s.customer === c.id &&
          s.business === v.business &&
          s.status !== "Deactivated" &&
          s.start <= v.end &&
          s.end >= v.start,
      )
    )
      throw Error("Overlapping subscription");
    return {
      business: v.business,
      package: v.package,
      amount: Number(v.amount),
      start: v.start,
      end: v.end,
      renewal: v.renewal,
      billingMode: v.billingMode,
      remarks: v.remarks || "",
      ...membershipConfig(v),
    };
  }
  function addExistingSubscription(c) {
    const root = base("Add Subscription");
    const f = form(
      root,
      [
        F("business", "Business", "select", biz(), $("business").value || ""),
        F("package", "Package", "select", []),
        F(
          "cycleType",
          "Billing Cycle",
          "select",
          ["Calendar Monthly", "Package Days", "Package Months"],
          "Calendar Monthly",
        ),
        F(
          "cycleLength",
          "Package Duration (days or months)",
          "number",
          [],
          "30",
          false,
        ),
        N("amount", "Monthly Fee / Total Package Fee"),
        D("start", "Start Date"),
        D("end", "End Date"),
        F("renewal", "Auto Renewal", "select", ["No", "Yes"], "No"),
        F(
          "billingMode",
          "Invoice Mode",
          "select",
          ["Manual", "Auto"],
          "Manual",
        ),
        F("remarks", "Remarks", "text", [], "", false),
        F("reason", "Reason for Change"),
      ],
      (v) =>
        save(() => {
          if (!v.reason.trim()) throw Error("Reason required");
          const config = validateNewSubscription(c, v);
          if (
            arr("Change Requests").some(
              (r) =>
                r.type === "Subscription Add" &&
                r.customer === c.id &&
                r.status === "Pending" &&
                r.config?.business === config.business,
            )
          )
            throw Error(
              "A subscription request is already pending for this business",
            );
          arr("Change Requests").push({
            id: uid(),
            record: c.id,
            customer: c.id,
            name: c.name,
            type: "Subscription Add",
            business: config.business,
            date: today(),
            remarks: v.reason,
            status: "Pending",
            requestedBy: "Owner",
            config,
            changes: Object.entries(config).map(([field, next]) => ({
              field,
              old: "",
              next,
            })),
          });
          audit("Subscription requested", c.id);
        }),
      "Submit Change Request",
    );
    bindBusinessPackages(f);
  }
  function validateTenantChange(r, target) {
    if (
      r.type === "Subscription Edit" &&
      target.cycleType &&
      target.cycleType !== "Calendar Monthly"
    )
      throw Error(
        "Fixed package edits require a separate billing adjustment; existing invoices preserved",
      );
    const allowed =
      r.type === "Tenant Edit"
        ? [
            "name",
            "room",
            "phone",
            "email",
            "address",
            "property",
            "type",
            "remarks",
          ]
        : [
            "business",
            "package",
            "amount",
            "start",
            "end",
            "renewal",
            "billingMode",
            "remarks",
          ];
    if (
      !Array.isArray(r.changes) ||
      !r.changes.length ||
      r.changes.some(
        (x) =>
          !allowed.includes(x.field) ||
          String(target[x.field] ?? "") !== String(x.old),
      )
    )
      throw Error("Record changed; submit a fresh request");
    const next = {
      ...target,
      ...Object.fromEntries(r.changes.map((x) => [x.field, x.next])),
    };
    if (r.type === "Tenant Edit") {
      if (
        !next.name?.trim() ||
        !next.room?.trim() ||
        !/^\d{10}$/.test(next.phone) ||
        arr("Customers").some(
          (c) => c.id !== target.id && c.phone === next.phone,
        ) ||
        !["Tenant", "Outside Customer"].includes(next.type)
      )
        throw Error("Invalid tenant details or duplicate mobile");
      if (
        next.property &&
        !arr("Properties").some((p) => p.name === next.property) &&
        next.property !== target.property
      )
        throw Error("Invalid property");
    } else {
      if (
        !biz().includes(next.business) ||
        (!(
          next.business === target.business && next.package === target.package
        ) &&
          !arr("Packages").some(
            (p) =>
              p.business === next.business &&
              p.name === next.package &&
              masterActive(p),
          )) ||
        !Number.isFinite(Number(next.amount)) ||
        Number(next.amount) <= 0 ||
        !validBillDate(next.start) ||
        !validBillDate(next.end) ||
        next.start > next.end
      )
        throw Error("Check business, package, fee and dates");
      if (
        arr("Subscriptions").some(
          (s) =>
            s.id !== target.id &&
            s.customer === target.customer &&
            s.business === next.business &&
            s.status !== "Deactivated" &&
            s.start <= next.end &&
            s.end >= next.start,
        )
      )
        throw Error("Overlapping subscription");
      if (next.business !== target.business) {
        if (next.start < target.start || next.start > shiftDay(target.end, 1))
          throw Error(
            "Transfer date must be within the original subscription or immediately after it",
          );
        planTransfer(target, next);
      } else if (
        arr("Invoices").some(
          (i) =>
            i.subscription === target.id &&
            (i.start < next.start || i.end > next.end),
        )
      )
        throw Error("Change conflicts with existing invoices");
    }
    return next;
  }
  function profile(c) {
    let root = base("Tenant Profile");
    const head = tenantCard(root, c.name, [
      ["Customer ID", c.id],
      ["Room Number", c.room],
      ["Customer Type", c.type || c.customerType],
    ]);
    head.append(
      btn("Edit Details", () => editTenant(c), true),
      btn("Add Subscription", () => addExistingSubscription(c), true),
      btn("Archive tenant", () => archiveTenant(c)),
    );
    tenantCard(root, "Personal Information", [
      ["Full Name", c.name],
      ["Mobile Number", c.phone],
      ["Email Address", c.email],
      ["Address", c.address],
      ["Registered Property", c.property],
      ["Registration Date", c.createdAt],
      ["Remarks", c.remarks],
    ]);
    const ss = arr("Subscriptions").filter(
      (s) => s.customer === c.id && scope(s),
    );
    for (const s of ss) {
      const card = tenantCard(root, "Subscription Details — " + s.business, [
        ["Package", s.package],
        ["Monthly Fee", money(s.amount)],
        ["Start Date", s.start],
        ["End Date", subscriptionEnd(s)],
        ["Auto Renewal", s.renewal],
        ["Invoice Mode", s.billingMode || "Manual"],
        [
          "Status",
          s.status === "Deactivated"
            ? "Deactivated"
            : active(s)
              ? "Active"
              : s.start > today()
                ? "Scheduled"
                : "Expired",
        ],
        ["Remarks", s.remarks],
      ]);
      if (s.status !== "Deactivated")
        card.append(
          btn("Edit Subscription", () => editTenant(c, s), true),
          btn("Deactivate", () => request(s, "Subscription")),
        );
    }
    root.append(el("h3", "Customer Ledger — Payments & Advance"));
    const ledger = arr("Payments").filter(
      (p) => p.customer === c.id && paymentScope(p),
    );
    root.append(
      el(
        "p",
        "Available advance: " +
          money(sum(ledger.filter((p) => p.advance && !p.invoice))),
      ),
    );
    table(
      root,
      [
        "Receipt Date",
        "Business",
        "Invoice / Credit",
        "Amount",
        "Adjustment Date",
        "Receipt ID",
      ],
      ledger.map((p) => [
        p.date,
        p.business,
        p.invoice || "Advance credit",
        money(p.amount),
        p.adjustedAt || "—",
        p.receiptId || p.id,
      ]),
    );
    root.append(el("h3", "Invoice Ledger"));
    table(
      root,
      ["Invoice", "Business", "Amount", "Applied", "Due"],
      arr("Invoices")
        .filter((i) => i.customer === c.id && scope(i))
        .map((i) => [
          i.number || i.id,
          i.business,
          money(i.amount),
          money(paidAmount(i)),
          money(balance(i)),
        ]),
    );
    root.append(el("h3", "Change Request History"));
    table(
      root,
      ["Date", "Type", "Reason", "Status", "Action"],
      arr("Change Requests")
        .filter(
          (r) =>
            r.customer === c.id ||
            r.record === c.id ||
            ss.some((s) => s.id === r.record),
        )
        .map((r) => [
          r.date,
          r.type,
          r.remarks,
          r.status,
          btn("View Details", () => changeDetails(r)),
        ]),
    );
  }
  function changeDetails(r) {
    if (r.type === "Entry Activation" && r.status === "Pending") {
      const p = arr("Pending Entries").find((x) => x.id === r.record);
      if (!p) return show("Change Approval");
      const root = base("Activation Approval");
      pendingCard(root, p);
      details(root, p.config || {});
      root.append(
        btn(
          "Approve & Activate",
          () =>
            save(() => {
              const target = arr("Pending Entries").find(
                (x) => x.id === p.id && x.status === "Awaiting Approval",
              );
              if (!target) throw Error("Request no longer pending");
              activatePending(target);
              arr("Change Requests").push({
                ...r,
                id: uid(),
                status: "Approved",
                reviewedBy: "Owner",
                reviewedAt: new Date().toISOString(),
              });
            }),
          true,
        ),
        btn("Return for Correction", () =>
          save(() => {
            const target = arr("Pending Entries").find(
              (x) => x.id === p.id && x.status === "Awaiting Approval",
            );
            if (!target) throw Error("Request no longer pending");
            target.status = "Configuration Pending";
            arr("Change Requests").push({
              ...r,
              id: uid(),
              status: "Rejected",
              reviewedBy: "Owner",
              reviewedAt: new Date().toISOString(),
              decisionReason: "Returned for correction",
            });
            audit("Returned for correction", p.id);
          }),
        ),
      );
      return;
    }
    const root = base("Change Request Details");
    tenantCard(root, r.name || "Change Request", [
      ["Type", r.type],
      ["Status", r.status],
      ["Reason", r.remarks],
      ["Requested By", r.requestedBy || "Owner (legacy)"],
      ["Date", r.date],
      ["Reviewed By", r.reviewedBy],
      ["Reviewed At", r.reviewedAt],
      ["Decision Reason", r.decisionReason],
    ]);
    if (r.type === "Payment Verification") {
      tenantCard(root, "Payment verification", [
        ["Business", r.business],
        ["Invoice", r.record],
        ["Amount", money(r.config.amount)],
        ["Payment date", r.config.date],
        ["Mode", r.config.mode],
        ["Reference", r.config.reference],
        ["Remarks", r.config.remarks],
      ]);
      if (r.proof && validEvidence(r.proof)) {
        const img = el("img");
        img.src = r.proof;
        img.alt = "Payment evidence";
        img.style.maxWidth = "100%";
        img.style.maxHeight = "400px";
        root.append(img);
      }
    }
    if (["Expense Add", "Expense Edit"].includes(r.type)) {
      const e = r.config;
      tenantCard(root, "Expense verification", [
        ["Bill", e.billNumber],
        ["Category", e.category],
        ["Amount paid", money(e.paid)],
        [
          "Vendor",
          arr("Vendors").find((v) => v.id === e.vendor)?.name || "Direct",
        ],
      ]);
      table(
        root,
        ["Item", "Qty", "Unit", "Rate"],
        e.items.map((x) => [x.name, x.qty, x.unit, money(x.rate)]),
      );
      if (e.proof && validEvidence(e.proof)) {
        const img = el("img");
        img.src = e.proof;
        img.style.maxWidth = "100%";
        root.append(img);
      }
    }
    if (r.deletedEntry) pendingCard(root, r.deletedEntry);
    if (r.type === "Pending Entry Delete" && !r.deletedEntry) {
      const p = arr("Pending Entries").find((x) => x.id === r.record);
      if (p) pendingCard(root, p);
    }
    if (r.changes)
      table(
        root,
        ["Field", "Old Value", "New Value"],
        r.changes.map((x) => [tenantLabels[x.field] || x.field, x.old, x.next]),
      );
    if (r.type === "Subscription Edit" && r.status === "Pending") {
      const t = arr("Subscriptions").find((x) => x.id === r.record);
      if (t) {
        try {
          const n = validateTenantChange(r, t);
          if (n.business !== t.business) {
            const p = planTransfer(t, n);
            tenantCard(root, "Transfer allocation preview", [
              [
                "Invoice amount moved",
                money(p.reduce((a, x) => a + x.moved, 0) / 100),
              ],
              [
                "Received payment moved",
                money(
                  p.reduce(
                    (a, x) => a + x.parts.reduce((b, y) => b + y.move, 0),
                    0,
                  ) / 100,
                ),
              ],
              [
                "Allocation",
                "Proportional by billed days; original invoice rate retained",
              ],
            ]);
          }
        } catch (e) {
          root.append(el("p", e.message));
        }
      }
    }
    if (r.scheduledTransfer)
      tenantCard(root, "Scheduled Transfer", [
        ["Effective date", r.scheduledTransfer.next.start],
        ["Destination", r.scheduledTransfer.next.business],
        ["Execution issue", r.executionError || "None"],
      ]);
    if (r.transferHistory)
      tenantCard(root, "Transfer audit", [
        ["Original invoices", r.transferHistory.invoices.length],
        ["Original payments", r.transferHistory.payments.length],
        ["Destination subscription", r.transferTo],
      ]);
    if (r.status === "Pending" && subpage === "Change Approval") {
      root.append(
        btn(
          "Approve",
          () => {
            if (confirm("Approve this request?")) decideChange(r, true);
          },
          true,
        ),
        btn("Reject", () => {
          const reason = prompt("Reason for rejection");
          if (reason?.trim()) decideChange(r, false, reason.trim());
        }),
      );
    }
  }

  function closeBilling(w, sub, r, day, newId) {
    if (sub.cycleType && sub.cycleType !== "Calendar Monthly") {
      let ok = false;
      for (let n = 1; n <= 10000; n++) {
        const end = membershipShift(
          membershipBoundary(sub.start, sub.cycleType, sub.cycleLength, n),
          -1,
        );
        if (end === r.date) {
          ok = true;
          break;
        }
        if (end > r.date) break;
      }
      if (!ok)
        throw Error(
          "Fixed package deactivation must be on the last day of a membership cycle",
        );
    }

    const date = r.date,
      cents = (n) => Math.round(Number(n) * 100),
      days = (a, b) => 1 + (Date.parse(b) - Date.parse(a)) / 86400000;
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      date < sub.start
    )
      throw Error("Invalid last active date");
    if (sub.status === "Deactivated" || sub.transferClosed)
      throw Error("Subscription already closed");
    if (sub.renewal !== "Yes" && date > sub.end)
      throw Error("Date exceeds fixed package");
    const history = {
      subscription: structuredClone(sub),
      invoices: [],
      payments: [],
    };
    for (const i of w.Invoices.filter(
      (i) => i.subscription === sub.id && i.end > date,
    )) {
      if (
        w["Change Requests"].some(
          (x) => x.record === i.id && x.status === "Pending",
        )
      )
        throw Error("Resolve pending invoice edit first");
      const old = cents(i.amount),
        n = Math.round(
          (old * Math.max(0, days(i.start, date))) / days(i.start, i.end),
        );
      if (!Number.isSafeInteger(n) || n < 0 || n > old)
        throw Error("Invalid invoice amount");
      history.invoices.push(structuredClone(i));
      let keep = n;
      for (const p of w.Payments.filter((p) => p.invoice === i.id)) {
        const a = cents(p.amount),
          used = Math.min(keep, a);
        if (!Number.isSafeInteger(a) || a < 0) throw Error("Invalid payment");
        keep -= used;
        if (used === a) continue;
        history.payments.push(structuredClone(p));
        const credit = {
          ...p,
          id: newId(),
          invoice: null,
          advance: true,
          advanceAfter: date,
          customer: i.customer,
          business: i.business,
          amount: (a - used) / 100,
          correctionSource: p.id,
        };
        if (used) p.amount = used / 100;
        else {
          Object.assign(p, credit, { id: p.id });
          continue;
        }
        w.Payments.push(credit);
      }
      i.amount = n / 100;
      if (date >= i.start) i.end = date;
      else i.voided = true;
      i.status = keep === 0 ? "Paid" : keep === n ? "Unpaid" : "Partial";
      i.correctionRequest = r.id;
    }
    sub.end = date;
    sub.renewal = "No";
    sub.deactivationDate = date;
    r.deactivationHistory = history;
    if (date < day) {
      sub.status = "Deactivated";
      sub.deactivatedAt = date;
      r.status = "Approved";
    } else r.status = "Scheduled";
  }

  function decideChange(r, approve, reason = "") {
    save(() => {
      r = arr("Change Requests").find((x) => x.id === r.id);
      if (!r) throw Error("Request unavailable");
      if (r.status !== "Pending") throw Error("Already reviewed");
      if (approve) {
        if (["Expense Add", "Expense Edit"].includes(r.type)) {
          const e = normalizeExpense(
            db,
            r.business,
            r.config,
            r.requestedBy,
            r.record,
          );
          if (r.type === "Expense Edit") {
            const existing = arr("Expenses").find((row) => row.id === r.record);
            if (
              !existing ||
              Number(existing.amount) !== Number(r.beforeExpense?.amount) ||
              expensePaid(existing) !== r.beforeExpense?.paid ||
              (existing.vendor || "") !== r.beforeExpense?.vendor ||
              (existing.billNumber || "") !== r.beforeExpense?.billNumber
            )
              throw Error("Expense changed since this request was submitted");
            if (e.amount < expensePaid(existing))
              throw Error("Expense total is below the amount paid");
            const payments = existing.vendorPayments || [];
            const mode =
              expensePaid(existing) === e.amount ? existing.mode : "Credit";
            Object.assign(existing, e, {
              vendorPayments: payments,
              mode,
              createdBy: existing.createdBy,
              proof: e.proof || existing.proof,
            });
            audit("Expense edit approved", e.id);
          } else {
            arr("Expenses").push(e);
            audit("Expense approved", e.id);
          }
        } else if (r.type === "Payment Verification") {
          const i = arr("Invoices").find(
            (x) =>
              x.id === r.record &&
              x.business === r.business &&
              x.customer === r.customer,
          );
          if (!i) throw Error("Invoice unavailable");
          r.receiptId = recordReceipt(db, i, r.config, "Owner", uid);
          audit("Payment verified", i.id);
        } else if (r.type === "Master Edit" || r.type === "Master Deactivate") {
          applyMasterChange(r);
        } else if (r.type === "Pending Entry Delete") {
          const p = arr("Pending Entries").find((x) => x.id === r.record);
          if (
            !p ||
            !["Configuration Pending", "Awaiting Approval"].includes(p.status)
          )
            throw Error("Pending entry no longer available");
          r.deletedEntry = structuredClone(p);
          db["Pending Entries"] = arr("Pending Entries").filter(
            (x) => x.id !== r.record,
          );
          audit("Pending entry removed", r.record);
        } else if (r.type === "Subscription Add") {
          const c = arr("Customers").find((x) => x.id === r.customer);
          if (!c) throw Error("Customer missing");
          const v = validateNewSubscription(c, r.config);
          arr("Subscriptions").push({
            ...v,
            id: uid(),
            customer: c.id,
            status: "Active",
            billing:
              v.cycleType && v.cycleType !== "Calendar Monthly"
                ? "Package"
                : "Monthly",
          });
          audit("Subscription added", c.id);
        } else if (r.type === "Invoice Edit") {
          const target = arr("Invoices").find((x) => x.id === r.record);
          if (!target) throw Error("Invoice missing");
          Object.assign(target, validateInvoiceChange(r, target));
        } else if (["Tenant Edit", "Subscription Edit"].includes(r.type)) {
          const target = arr(
            r.type === "Tenant Edit" ? "Customers" : "Subscriptions",
          ).find((x) => x.id === r.record);
          if (!target) throw Error("Record missing");
          const next = validateTenantChange(r, target);
          if (
            r.type === "Subscription Edit" &&
            next.business !== target.business
          ) {
            if (next.start > today()) {
              r.scheduledTransfer = { next, source: structuredClone(target) };
            } else applyTransfer(target, next, r);
          } else Object.assign(target, next);
          if (r.type === "Tenant Edit") target.customerType = target.type;
        } else {
          if (!["Vendor", "Subscription"].includes(r.type))
            throw Error("Unknown request");
          const target = arr(
            r.type === "Vendor" ? "Vendors" : "Subscriptions",
          ).find((x) => x.id === r.record);
          if (!target) throw Error("Record missing");
          if (r.type === "Subscription")
            closeBilling(db, target, r, today(), uid);
          else {
            target.status = "Deactivated";
            target.deactivatedAt = today();
          }
        }
      }
      r.status = approve
        ? r.scheduledTransfer ||
          (r.type === "Subscription" && r.date >= today())
          ? "Scheduled"
          : "Approved"
        : "Rejected";
      r.reviewedBy = "Owner";
      r.reviewedAt = new Date().toISOString();
      r.decisionReason = reason;
      audit(r.status + " change", r.record);
    });
  }
  function changeApproval(root) {
    const tabs = el("div"),
      area = el("div");
    tabs.className = "actions";
    root.append(tabs, area);
    const rows = [
      ...arr("Change Requests"),
      ...arr("Pending Entries")
        .filter((p) => p.status === "Awaiting Approval")
        .map((p) => ({
          id: "activation:" + p.id,
          record: p.id,
          name: p.name,
          type: "Entry Activation",
          date: p.date || p.createdAt || "",
          remarks: p.remarks || "",
          status: "Pending",
          requestedBy: p.submittedBy || p.createdBy || "Not Recorded",
          config: p.config,
        })),
    ];
    function draw(status) {
      tabs.replaceChildren();
      area.replaceChildren();
      for (const st of [
        "Pending",
        "Scheduled",
        "Transfer Blocked",
        "Approved",
        "Rejected",
      ])
        tabs.append(
          btn(
            st + " (" + rows.filter((r) => r.status === st).length + ")",
            () => draw(st),
            st === status,
          ),
        );
      table(
        area,
        ["Name", "Type", "Date", "Reason", "Status", "Action"],
        rows
          .filter((r) => r.status === status)
          .map((r) => [
            r.name,
            r.type,
            r.date,
            r.remarks,
            r.status,
            btn("View Details", () => changeDetails(r)),
          ]),
      );
    }
    draw("Pending");
  }
  function request(r, type) {
    let root = base("Deactivation Request");
    form(
      root,
      [D("date", "Effective Date"), F("remarks", "Reason")],
      (v) =>
        save(() => {
          if (
            !validBillDate(v.date) ||
            !v.remarks.trim() ||
            (type === "Subscription" &&
              (v.date < r.start || (r.renewal !== "Yes" && v.date > r.end))) ||
            (type === "Vendor" && v.date !== today())
          )
            throw Error("Invalid effective date or reason");
          if (
            arr("Change Requests").some(
              (x) =>
                x.record === r.id &&
                ["Pending", "Scheduled"].includes(x.status),
            )
          )
            throw Error("Already pending");
          arr("Change Requests").push({
            ...v,
            id: uid(),
            record: r.id,
            type,
            status: "Pending",
            requestedBy: "Owner",
            requestedAt: today(),
            name: r.name || customer(r.customer).name,
          });
          audit("Deactivation requested", r.id);
        }),
      "Submit Request",
    );
  }

  function paymentScope(p) {
    return p.advance === true && !p.invoice
      ? scope(p)
      : arr("Invoices").some((i) => i.id === p.invoice && scope(i));
  }
  function paidAmount(i) {
    return round(sum(arr("Payments").filter((p) => p.invoice === i.id)));
  }

  function invoiceStatus(i) {
    return paidAmount(i) >= Number(i.amount)
      ? "Paid"
      : paidAmount(i) > 0
        ? "Partial"
        : "Unpaid";
  }
  function validateInvoiceChange(r, i) {
    const allowed = ["start", "end", "amount", "remarks", "dueDate"];
    if (
      !r.changes?.length ||
      r.changes.some(
        (x) =>
          !allowed.includes(x.field) ||
          String(i[x.field] ?? "") !== String(x.old),
      )
    )
      throw Error("Stale or invalid change");
    const n = {
      ...i,
      ...Object.fromEntries(r.changes.map((x) => [x.field, x.next])),
    };
    if (
      !validBillDate(n.start) ||
      !validBillDate(n.end) ||
      n.start > n.end ||
      !Number.isFinite(Number(n.amount)) ||
      Number(n.amount) < paidAmount(i) ||
      Number(n.amount) <= 0 ||
      (n.dueDate && !validBillDate(n.dueDate))
    )
      throw Error("Invalid dates or amount below payments received");
    if (
      arr("Invoices").some(
        (x) =>
          x.id !== i.id &&
          x.subscription === i.subscription &&
          x.start <= n.end &&
          x.end >= n.start,
      )
    )
      throw Error("Overlapping invoice");
    n.amount = round(Number(n.amount));
    return n;
  }
  function editInvoice(i) {
    const root = base("Edit Invoice");
    form(
      root,
      [
        F("start", "Start Date", "date", [], i.start),
        F("end", "End Date", "date", [], i.end),
        F("amount", "Amount", "number", [], i.amount),
        F("dueDate", "Due Date", "date", [], i.dueDate || "", false),
        F("remarks", "Invoice Remarks", "text", [], i.remarks || "", false),
        F("reason", "Reason for Change"),
      ],
      (v) =>
        save(() => {
          if (!v.reason.trim()) throw Error("Reason required");
          if (
            arr("Change Requests").some(
              (r) => r.record === i.id && r.status === "Pending",
            )
          )
            throw Error("Already pending");
          const changes = Object.keys(v)
            .filter(
              (k) => k !== "reason" && String(i[k] ?? "") !== String(v[k]),
            )
            .map((k) => ({
              field: k,
              old: i[k] ?? "",
              next: k === "amount" ? Number(v[k]) : v[k],
            }));
          const r = {
            id: uid(),
            record: i.id,
            customer: i.customer,
            business: i.business,
            name: customer(i.customer).name,
            type: "Invoice Edit",
            date: today(),
            remarks: v.reason,
            status: "Pending",
            requestedBy: "Owner",
            changes,
          };
          validateInvoiceChange(r, i);
          arr("Change Requests").push(r);
          audit("Invoice edit requested", i.id);
        }),
      "Submit Change Request",
    );
  }
  function invoiceView(i) {
    const root = base("Invoice Details"),
      c = customer(i.customer);
    const h = tenantCard(root, i.number || i.id, [
      ["Status", invoiceStatus(i)],
      ["Invoice Amount", money(i.amount)],
      ["Received", money(paidAmount(i))],
      ["Pending", money(Math.max(0, balance(i)))],
    ]);
    h.append(
      btn("Edit Invoice", () => editInvoice(i), true),
      btn("Preview / Print / Save PDF", () => printInvoice(i)),
    );
    tenantCard(root, "Customer Information", [
      ["Name", c.name],
      ["Customer ID", c.id],
      ["Room", c.room],
      ["Business", i.business],
    ]);
    tenantCard(root, "Billing Information", [
      ["Package", i.package],
      ["Start", i.start],
      ["End", i.end],
      ["Invoice Date", i.date],
      ["Due Date", i.dueDate],
      ["Remarks", i.remarks],
    ]);
    root.append(el("h3", "Payment History"));
    table(
      root,
      ["Date", "Amount", "Mode", "Reference", "Remarks"],
      arr("Payments")
        .filter((p) => p.invoice === i.id)
        .map((p) => [
          p.date,
          money(p.amount),
          p.mode || p.method,
          p.reference,
          p.remarks,
        ]),
    );
    root.append(el("h3", "Change Request History"));
    table(
      root,
      ["Date", "Reason", "Status", "Action"],
      arr("Change Requests")
        .filter((r) => r.record === i.id)
        .map((r) => [
          r.date,
          r.remarks,
          r.status,
          btn("View Details", () => changeDetails(r)),
        ]),
    );
  }
  function mark(i) {
    let root = base("Mark Payment");
    details(root, {
      tenant: customer(i.customer).name,
      pending: money(balance(i)),
      advance: money(
        sum(
          arr("Payments").filter(
            (p) =>
              p.advance &&
              p.customer === i.customer &&
              p.business === i.business,
          ),
        ),
      ),
    });
    form(
      root,
      [
        F(
          "amount",
          "Received Amount (extra becomes advance)",
          "number",
          [],
          balance(i),
        ),
        D("date", "Payment Date"),
        F("mode", "Payment Mode", "select", [
          "Cash",
          "UPI",
          "Bank Transfer",
          "Other",
        ]),
        F("reference", "Transaction Reference", "text", [], "", false),
        F("remarks", "Remarks", "text", [], "", false),
      ],
      (v) =>
        save(() => {
          recordReceipt(db, i, v, "Owner", uid);
          audit("Payment marked", i.id);
        }),
      "Confirm Payment",
    );
  }

  function invoicePanel(root) {
    const metrics = el("div"),
      filters = el("div"),
      area = el("div");
    for (const x of [metrics, filters])
      Object.assign(x.style, {
        display: "flex",
        flexWrap: "wrap",
        gap: "5px",
        margin: "8px 0",
      });
    root.append(metrics, filters, area);
    const period = el("select"),
      status = el("select"),
      from = el("input"),
      to = el("input");
    from.type = to.type = "date";
    for (const v of [
      "Today",
      "7 Days",
      "Current Month",
      "Last Month",
      "6 Months",
      "Custom Date",
    ])
      period.add(new Option(v, v));
    period.value = "Current Month";
    for (const v of [
      "All Invoices",
      "Paid",
      "Unpaid",
      "Partial",
      "Generated",
      "Not Generated",
    ])
      status.add(new Option(v, v));
    filters.append(
      period,
      from,
      to,
      status,
      btn(
        "Generate Manual Invoices",
        () => generateManual(from.value, to.value),
        true,
      ),
    );
    function dates() {
      const d = today(),
        m = d.slice(0, 7) + "-01";
      from.hidden = to.hidden = period.value !== "Custom Date";
      if (period.value === "Today") {
        from.value = to.value = d;
      } else if (period.value === "Current Month") {
        from.value = m;
        to.value = monthEnd(m);
      } else if (period.value === "Last Month") {
        to.value = shiftDay(m, -1);
        from.value = to.value.slice(0, 7) + "-01";
      } else if (period.value === "7 Days") {
        from.value = shiftDay(d, -6);
        to.value = d;
      } else if (period.value === "6 Months") {
        const x = new Date(m);
        x.setUTCMonth(x.getUTCMonth() - 5);
        from.value = x.toISOString().slice(0, 10);
        to.value = monthEnd(m);
      }
      draw();
    }
    function draw() {
      metrics.replaceChildren();
      area.replaceChildren();
      if (
        !validBillDate(from.value) ||
        !validBillDate(to.value) ||
        from.value > to.value ||
        Date.parse(to.value) - Date.parse(from.value) > 366 * 86400000
      ) {
        area.append(el("p", "Select a valid range up to one year"));
        return;
      }
      const rows = arr("Invoices")
          .filter((i) => scope(i) && !i.voided)
          .filter((i) => i.start <= to.value && i.end >= from.value),
        missing = billCandidates(from.value, to.value);
      for (const [k, v] of [
        ["Total", rows.length],
        ["Value", money(sum(rows))],
        ["Paid", rows.filter((i) => invoiceStatus(i) === "Paid").length],
        ["Unpaid", rows.filter((i) => invoiceStatus(i) === "Unpaid").length],
        ["Partial", rows.filter((i) => invoiceStatus(i) === "Partial").length],
        ["Received", money(rows.reduce((n, i) => n + paidAmount(i), 0))],
        [
          "Pending",
          money(rows.reduce((n, i) => n + Math.max(0, balance(i)), 0)),
        ],
        ["Generated", rows.length],
        ["Not Generated", missing.length],
      ]) {
        const x = el("span", k + ": " + v);
        Object.assign(x.style, {
          fontSize: "12px",
          padding: "4px 7px",
          border: "1px solid #ddd",
          borderRadius: "4px",
          color: ["Paid", "Received"].includes(k)
            ? "#218346"
            : ["Pending", "Unpaid", "Not Generated"].includes(k)
              ? "#b65300"
              : "inherit",
        });
        metrics.append(x);
      }
      const data = rows
        .filter((i) =>
          ["All Invoices", "Generated", invoiceStatus(i)].includes(
            status.value,
          ),
        )
        .map((i) => [
          i.number || i.id,
          customer(i.customer).name,
          i.business,
          i.start + " – " + i.end,
          money(i.amount),
          invoiceStatus(i),
          btn("View Details", () => invoiceView(i)),
        ]);
      if (["All Invoices", "Not Generated"].includes(status.value))
        for (const c of missing)
          data.push([
            "—",
            customer(c.sub.customer).name,
            c.sub.business,
            c.start + " – " + c.end,
            money(c.amount),
            "Not Generated (" + (c.sub.billingMode || "Manual") + ")",
            "—",
          ]);
      table(
        area,
        [
          "Invoice ID",
          "Name",
          "Business",
          "Period",
          "Amount",
          "Status",
          "Details",
        ],
        data,
        true,
      );
    }
    period.onchange = dates;
    from.onchange = to.onchange = status.onchange = draw;
    dates();
  }

  function compact(root, label) {
    const x = el("span", label);
    Object.assign(x.style, {
      display: "inline-block",
      marginLeft: "10px",
      padding: "3px 8px",
      fontSize: "12px",
      fontWeight: "600",
      background: "#fff0e2",
      color: "#b65300",
      border: "1px solid #edb878",
      borderRadius: "4px",
    });
    root.querySelector("h2").append(x);
    return x;
  }
  function deactivated() {
    return arr("Change Requests")
      .filter(
        (r) =>
          r.status === "Approved" &&
          ["Vendor", "Subscription"].includes(r.type),
      )
      .filter((r) => {
        const target = arr(
          r.type === "Vendor" ? "Vendors" : "Subscriptions",
        ).find((x) => x.id === r.record);
        return !$("business").value || (target && scope(target));
      });
  }
  function reportPick(values) {
    const x = el("select");
    for (const v of values) x.add(new Option(v.label ?? v, v.value ?? v));
    return x;
  }
  function rangeControls(root, draw) {
    const bar = el("div");
    bar.className = "actions";
    const p = reportPick([
        "Today",
        "7 Days",
        "Current Month",
        "Last Month",
        "6 Months",
        "Custom Date",
        "All Dates",
      ]),
      a = el("input"),
      b = el("input");
    a.type = b.type = "date";
    bar.append(p, a, b);
    root.append(bar);
    p.value = "Current Month";
    function update() {
      const d = today(),
        m = d.slice(0, 7) + "-01";
      a.hidden = b.hidden = p.value !== "Custom Date";
      switch (p.value) {
        case "Today":
          a.value = b.value = d;
          break;
        case "7 Days":
          a.value = shiftDay(d, -6);
          b.value = d;
          break;
        case "Current Month":
          a.value = m;
          b.value = monthEnd(m);
          break;
        case "Last Month":
          b.value = shiftDay(m, -1);
          a.value = b.value.slice(0, 7) + "-01";
          break;
        case "6 Months": {
          const x = new Date(m);
          x.setUTCMonth(x.getUTCMonth() - 5);
          a.value = x.toISOString().slice(0, 10);
          b.value = monthEnd(m);
          break;
        }
      }
    }
    p.onchange = () => {
      update();
      draw();
    };
    a.onchange = b.onchange = draw;
    update();
    return {
      match: (d) =>
        p.value === "All Dates" ||
        (!!d &&
          a.value <= String(d).slice(0, 10) &&
          String(d).slice(0, 10) <= b.value),
      overlap: (a1, b1) =>
        p.value === "All Dates" || (a1 <= b.value && b1 >= a.value),
      valid: () =>
        p.value === "All Dates" ||
        (!!a.value && !!b.value && a.value <= b.value),
      label: () =>
        p.value === "All Dates" ? "All Dates" : a.value + " to " + b.value,
    };
  }

  function expenseForm(root, businesses, vendors, submit, initial) {
    const f = el("form"),
      g = el("div");
    g.className = "fields";
    root.append(f);
    f.append(g);
    function field(label, type, opts = []) {
      const l = el("label", label),
        i = el(type === "select" ? "select" : "input");
      if (type === "select")
        for (const o of opts)
          i.add(
            new Option(
              typeof o === "string" ? o : o.label,
              typeof o === "string" ? o : o.value,
            ),
          );
      else i.type = type;
      l.append(i);
      g.append(l);
      return i;
    }
    const b = field("Business", "select", businesses),
      v = field("Vendor / Direct purchase", "select"),
      bill = field("Bill number (optional for direct)", "text"),
      date = field("Expense date", "date"),
      cat = field("Category", "text");
    date.value = initial?.date || today();
    cat.value = initial?.category || "";
    bill.value = initial?.billNumber || "";
    function vendorsDraw() {
      v.replaceChildren(new Option("Direct purchase", ""));
      for (const x of vendors.filter(
        (x) => x.business === b.value && x.status !== "Deactivated",
      ))
        v.add(new Option(x.name, x.id));
    }
    b.onchange = vendorsDraw;
    vendorsDraw();
    v.value = initial?.vendor || "";
    const area = el("div"),
      total = el("h3"),
      rows = [];
    f.append(
      area,
      btn("Add item", () => add()),
      total,
    );
    function calc() {
      total.textContent =
        "Total: " +
        money(
          rows.reduce(
            (n, r) =>
              n + Math.round(Number(r.qty.value) * Number(r.rate.value) * 100),
            0,
          ) / 100,
        );
    }
    function add(item = {}) {
      const line = el("div");
      line.className = "fields";
      const r = {};
      for (const [k, label, type, val] of [
        ["name", "Item", "text", ""],
        ["qty", "Quantity", "number", "1"],
        ["unit", "Unit", "text", "Kg"],
        ["rate", "Rate", "number", "0"],
      ]) {
        const l = el("label", label),
          i = el("input");
        i.type = type;
        i.value = item[k] ?? val;
        i.required = true;
        if (type === "number") {
          i.min = "0";
          i.step = "any";
        }
        i.oninput = calc;
        l.append(i);
        line.append(l);
        r[k] = i;
      }
      line.append(
        btn("Remove", () => {
          if (rows.length > 1) {
            rows.splice(rows.indexOf(r), 1);
            line.remove();
            calc();
          }
        }),
      );
      rows.push(r);
      area.append(line);
      calc();
    }
    for (const item of initial?.items?.length ? initial.items : [{}]) add(item);
    const paid = field("Amount paid (0 if unpaid)", "number"),
      mode = field("Payment mode", "select", ["Cash", "UPI", "Bank Transfer"]),
      ref = field("Payment reference", "text"),
      remarks = field("Remarks", "text"),
      photo = field("Bill photo (optional, max 500 KB)", "file");
    photo.accept = "image/png,image/jpeg,image/webp";
    paid.value = "0";
    remarks.value = initial?.remarks || "";
    const reason = initial ? field("Reason for edit", "text") : null;
    if (reason) reason.required = true;
    paid.min = "0";
    paid.step = "0.01";
    const button = el("button", "Submit expense");
    button.type = "submit";
    button.className = "primary";
    f.append(button);
    f.onsubmit = async (e) => {
      e.preventDefault();
      button.disabled = true;
      try {
        let proof = initial?.proof || "";
        if (photo.files[0]) {
          const x = photo.files[0];
          if (
            x.size > 500000 ||
            !["image/png", "image/jpeg", "image/webp"].includes(x.type)
          )
            throw Error("Choose image under 500 KB");
          proof = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = reject;
            r.readAsDataURL(x);
          });
        }
        await submit(b.value, {
          vendor: v.value,
          billNumber: bill.value,
          date: date.value,
          category: cat.value,
          items: rows.map((r) =>
            Object.fromEntries(Object.entries(r).map(([k, i]) => [k, i.value])),
          ),
          paid: paid.value,
          mode: mode.value,
          reference: ref.value,
          remarks: remarks.value,
          proof,
          reason: reason?.value,
        });
      } catch (e) {
        alert(e.message);
      } finally {
        button.disabled = false;
      }
    };
  }
  function expenseDetails(root, e, owner) {
    root.replaceChildren();
    tenantCard(
      root,
      e.billNumber ? "Bill " + e.billNumber : "Expense details",
      [
        ["Business", e.business],
        ["Date", e.date],
        ["Category", e.category],
        ["Total", money(e.amount)],
        ["Paid", money(expensePaid(e))],
        ["Outstanding", money(Math.max(0, e.amount - expensePaid(e)))],
      ],
    );
    table(
      root,
      ["Item", "Qty", "Unit", "Rate", "Amount"],
      (e.items || [{ name: e.description, amount: e.amount }]).map((x) => [
        x.name,
        x.qty,
        x.unit,
        money(x.rate || 0),
        money(x.amount),
      ]),
    );
    if (e.proof && validEvidence(e.proof)) {
      const img = el("img");
      img.src = e.proof;
      img.style.maxWidth = "100%";
      img.style.maxHeight = "400px";
      root.append(img);
    }
    table(
      root,
      ["Payment date", "Mode", "Amount", "Reference"],
      (e.vendorPayments || []).map((x) => [
        x.date,
        x.mode,
        money(x.amount),
        x.reference,
      ]),
    );
    if (owner && e.amount - expensePaid(e) > 0)
      form(
        root,
        [
          D("date", "Payment date"),
          N("amount", "Amount"),
          F("mode", "Mode", "select", ["Cash", "UPI", "Bank Transfer"]),
          F("reference", "Reference", "text", [], "", false),
        ],
        async (v) => {
          await api("/api/expenses/payment", { body: { ...v, id: e.id } });
          notify("Vendor payment recorded");
          await navigate(selectedNav);
        },
        "Record payment",
      );
    root.append(btn("Back", () => navigate(selectedNav)));
  }

  function expenseList(root) {
    const badge = compact(root, "Total Expense: ₹0"),
      bar = el("div"),
      area = el("div");
    bar.className = "actions";
    const rows = arr("Expenses").filter(scope),
      business = reportPick([
        { label: "All Selected Businesses", value: "" },
        ...[...new Set(rows.map((r) => r.business).filter(Boolean))],
      ]),
      category = reportPick([
        { label: "All Categories", value: "" },
        ...[...new Set(rows.map((r) => r.category).filter(Boolean))],
      ]),
      vendor = reportPick([
        { label: "All Vendors / Direct", value: "" },
        { label: "Direct Expense", value: "__direct" },
        ...arr("Vendors")
          .filter(scope)
          .map((v) => ({ label: v.name, value: v.id })),
      ]);
    bar.append(business, category, vendor);
    root.append(bar);
    const dates = rangeControls(root, draw);
    root.append(area);
    function draw() {
      area.replaceChildren();
      const data = dates.valid()
        ? rows.filter(
            (r) =>
              (!business.value || r.business === business.value) &&
              (!category.value || r.category === category.value) &&
              (!vendor.value ||
                (vendor.value === "__direct"
                  ? !r.vendor
                  : r.vendor === vendor.value)) &&
              dates.match(r.date),
          )
        : [];
      badge.textContent = "Total Expense: " + money(sum(data));
      table(
        area,
        [
          "Date",
          "Business",
          "Category",
          "Vendor",
          "Bill",
          "Description",
          "Amount",
          "Paid",
          "Outstanding",
          "Action",
        ],
        data.map((r) => [
          r.date,
          r.business,
          r.category,
          arr("Vendors").find((v) => v.id === r.vendor)?.name || "Direct",
          r.billNumber,
          r.description,
          money(r.amount),
          money(expensePaid(r)),
          money(Math.max(0, r.amount - expensePaid(r))),
          btn("View Details", () =>
            expenseDetails(base("Expense Details"), r, true),
          ),
        ]),
      );
    }
    business.onchange = category.onchange = vendor.onchange = draw;
    draw();
  }

  function reportHTML(rows) {
    const keys = [...new Set(rows.flatMap(Object.keys))];
    return (
      "<table><thead><tr>" +
      keys.map((k) => "<th>" + esc(k) + "</th>").join("") +
      "</tr></thead><tbody>" +
      rows
        .map(
          (r) =>
            "<tr>" +
            keys.map((k) => "<td>" + esc(r[k]) + "</td>").join("") +
            "</tr>",
        )
        .join("") +
      "</tbody></table>"
    );
  }
  function exportXlsx(name, rows) {
    const keys = [...new Set(rows.flatMap(Object.keys))],
      xml = (v) =>
        esc(String(v ?? "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")),
      sheet =
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
        [keys, ...rows.map((r) => keys.map((k) => r[k]))]
          .map(
            (r, i) =>
              '<row r="' +
              (i + 1) +
              '">' +
              r
                .map((v) =>
                  typeof v === "number" && Number.isFinite(v)
                    ? "<c><v>" + v + "</v></c>"
                    : '<c t="inlineStr"><is><t xml:space="preserve">' +
                      xml(v) +
                      "</t></is></c>",
                )
                .join("") +
              "</row>",
          )
          .join("") +
        "</sheetData></worksheet>";
    const files = {
      "[Content_Types].xml":
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      "_rels/.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      "xl/workbook.xml":
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/worksheets/sheet1.xml": sheet,
    };
    const enc = new TextEncoder(),
      parts = [],
      central = [];
    let offset = 0,
      cs = 0;
    function crc(a) {
      let c = -1;
      for (const b of a) {
        c ^= b;
        for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
      }
      return (c ^ -1) >>> 0;
    }
    function header(n, fields) {
      const a = new Uint8Array(n),
        d = new DataView(a.buffer);
      for (const [o, v, w] of fields)
        w === 2 ? d.setUint16(o, v, true) : d.setUint32(o, v, true);
      return a;
    }
    for (const [k, v] of Object.entries(files)) {
      const n = enc.encode(k),
        a = enc.encode(v),
        c = crc(a),
        h = header(30, [
          [0, 0x04034b50],
          [4, 20, 2],
          [14, c],
          [18, a.length],
          [22, a.length],
          [26, n.length, 2],
        ]),
        ch = header(46, [
          [0, 0x02014b50],
          [4, 20, 2],
          [6, 20, 2],
          [16, c],
          [20, a.length],
          [24, a.length],
          [28, n.length, 2],
          [42, offset],
        ]);
      parts.push(h, n, a);
      central.push(ch, n);
      offset += h.length + n.length + a.length;
      cs += ch.length + n.length;
    }
    const end = header(22, [
        [0, 0x06054b50],
        [8, central.length / 2, 2],
        [10, central.length / 2, 2],
        [12, cs],
        [16, offset],
      ]),
      url = URL.createObjectURL(
        new Blob([...parts, ...central, end], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
      ),
      a = el("a");
    a.href = url;
    a.download = name + ".xlsx";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function csv(name, rows) {
    let keys = [...new Set(rows.flatMap(Object.keys))];
    let cell = (v) =>
      '"' +
      String(v ?? "")
        .replace(/^[=+@-]/, "'$&")
        .replace(/"/g, '""') +
      '"';
    let blob = new Blob(
      [
        [
          keys.map(cell).join(","),
          ...rows.map((r) => keys.map((k) => cell(r[k])).join(",")),
        ].join("\n"),
      ],
      { type: "text/csv" },
    );
    let a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = name + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function show(name) {
    subpage = name;
    let root = base(name);
    if (current === "Settings") return renderSettings(root, name);
    if (name === "Daily Sales") return showPos(root);
    if (name === "Customer Ledger") return ownerLedger(root);
    if (name === "Subscriptions") return subscriptionsList(root);
    if (name === "Access") return showAccess(root);
    if (name === "Archived Tenants") return archivedTenants(root);
    if (name === "Menu") return menuManager(root);
    if (name === "New Entry") return entry(root);
    if (name === "Pending Action") {
      const pending = arr("Pending Entries");
      const categories = [
        ...new Set([
          ...Object.keys(types),
          ...pending.map((r) => r.type).filter(Boolean),
        ]),
      ];
      const columns = {
        Tenant: [
          ["Name", "name"],
          ["Room", "room"],
          ["Property", (r) => r.property || r.address],
          ["Mobile", "phone"],
          ["Customer Type", "customerType"],
        ],
        Vendor: [
          ["Vendor Name", "name"],
          ["Vendor Type", "category"],
          ["Mobile", "phone"],
          ["Email", "email"],
          ["Address", "address"],
        ],
        Business: [
          ["Business Name", "name"],
          ["Business Type", "category"],
          ["Mobile", "phone"],
          ["Email", "email"],
          ["Address", "address"],
        ],
        Item: [
          ["Item Name", "name"],
          ["Business", "business"],
          ["Category", "category"],
          ["Unit", "unit"],
          ["Price", (r) => money(r.amount)],
        ],
        Package: [
          ["Package Name", "name"],
          ["Business", "business"],
          ["Category", "category"],
          ["Included Services", "services"],
          ["Duration (Days)", "days"],
          ["Price", (r) => money(r.amount)],
        ],
        Property: [
          ["Property Name", "name"],
          ["Property Type", "category"],
          ["Mobile", "phone"],
          ["Email", "email"],
          ["Address", "address"],
        ],
      };
      const heading = root.firstElementChild;
      const tabs = el("div");
      Object.assign(tabs.style, {
        display: "flex",
        flexWrap: "wrap",
        gap: "4px",
        marginBottom: "0",
        alignItems: "center",
      });
      const area = el("div");
      const frame = el("div");
      Object.assign(frame.style, {
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: "0",
        overflow: "hidden",
      });
      const header = el("div");
      Object.assign(header.style, {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "6px",
        flex: "0 0 auto",
        paddingBottom: "8px",
        background: "#fff",
      });
      if (heading) {
        heading.style.margin = "0 4px 0 0";
        header.append(heading);
      }
      header.append(tabs);
      Object.assign(area.style, {
        display: "flex",
        flexDirection: "column",
        flex: "1 1 auto",
        minHeight: "0",
        overflow: "hidden",
      });
      frame.append(header, area);
      root.append(frame);
      function draw(type) {
        root.dataset.pendingType = type;
        tabs.replaceChildren();
        area.replaceChildren();
        for (const t of categories) {
          const count = pending.filter((r) => r.type === t).length;
          const b = btn(t + " (" + count + ")", () => draw(t), t === type);
          Object.assign(b.style, {
            padding: "3px 6px",
            fontSize: "11px",
            lineHeight: "16px",
            whiteSpace: "nowrap",
            borderRadius: "4px",
          });
          b.setAttribute("aria-pressed", String(t === type));
          tabs.append(b);
        }
        const cols = columns[type] || [
          ["Name", "name"],
          ["Business", "business"],
          ["Category", "category"],
        ];
        table(
          area,
          ["ID", ...cols.map((c) => c[0]), "Status", "Action"],
          pending
            .filter((r) => r.type === type)
            .map((r) => [
              String(r.id ?? "").slice(0, 8),
              ...cols.map((c) =>
                typeof c[1] === "function" ? c[1](r) : r[c[1]],
              ),
              r.status,
              (() => {
                const a = el("div");
                a.className = "actions";
                a.append(
                  btn("View Details", () => review(r)),
                  btn("Edit", () => pendingEdit(r)),
                  btn("Delete", () => pendingDelete(r)),
                );
                return a;
              })(),
            ]),
        );
        const scroll = area.querySelector(".scroll");
        if (scroll)
          Object.assign(scroll.style, {
            flex: "0 1 auto",
            minHeight: "0",
            maxHeight: "none",
            overflow: "auto",
          });
      }
      draw(
        categories.includes(root.dataset.pendingType)
          ? root.dataset.pendingType
          : "Tenant",
      );
      return;
    }
    if (name === "Tenants") {
      let rows = arr("Customers")
        .filter((c) => !c.zArchived)
        .filter(
          (c) =>
            !$("business").value ||
            arr("Subscriptions").some((s) => s.customer === c.id && scope(s)),
        );
      if (name === "Tenants") {
        const heading = root.querySelector("h2");
        const count = el(
          "span",
          (name === "Tenants" ? "Total Tenants: " : "Total Customers: ") +
            new Set(rows.map((c) => c.id)).size,
        );
        Object.assign(count.style, {
          display: "inline-block",
          marginLeft: "10px",
          padding: "3px 8px",
          fontSize: "12px",
          fontWeight: "600",
          background: "#fff0e2",
          color: "#b65300",
          border: "1px solid #edb878",
          borderRadius: "4px",
          verticalAlign: "middle",
        });
        heading.append(count);
      }
      let q = el("input");
      q.placeholder = "Search tenant";
      root.append(q);
      let area = el("div");
      root.append(area);
      let draw = () => {
        area.replaceChildren();
        table(
          area,
          ["ID", "Room", "Name", "Phone", "Business", "Monthly Fee", "Action"],
          rows
            .filter((c) =>
              [c.id, c.name, c.room, c.phone]
                .join(" ")
                .toLowerCase()
                .includes(q.value.toLowerCase()),
            )
            .map((c) => {
              let ss = arr("Subscriptions").filter(
                (s) => s.customer === c.id && scope(s) && active(s),
              );
              return [
                c.id,
                c.room,
                c.name,
                c.phone,
                [...new Set(ss.map((s) => s.business))].join(", "),
                money(sum(ss)),
                btn("View Details", () => profile(c)),
              ];
            }),
          true,
        );
      };
      q.oninput = draw;
      draw();
      return;
    }
    if (name === "Vendors") {
      table(
        root,
        ["Name", "Type", "Phone", "Action"],
        arr("Vendors")
          .filter(scope)
          .filter((v) => v.status !== "Deactivated")
          .map((v) => [
            v.name,
            v.category || v.type,
            v.phone,
            btn("View Details", () => {
              let r = base("Vendor Details");
              details(r, v);
              table(
                r,
                ["Date", "Description", "Amount"],
                arr("Expenses")
                  .filter((e) => e.vendor === v.id)
                  .map((e) => [e.date, e.description, money(e.amount)]),
              );
              r.append(btn("Deactivate", () => request(v, "Vendor")));
            }),
          ]),
      );
      return;
    }
    if (["Invoices", "Pending Payments", "Received Payments"].includes(name)) {
      if (name === "Invoices") return invoicePanel(root);
      let rows = arr("Invoices").filter((i) => scope(i) && !i.voided);
      if (name === "Pending Payments")
        rows = rows.filter((i) => balance(i) > 0);
      if (name === "Received Payments") {
        const receipts = arr("Payments").filter(paymentScope);
        paymentTotal(root, name, sum(receipts));
        staffList(
          root,
          name,
          receipts,
          { customers: arr("Customers"), invoices: arr("Invoices") },
          () => show(name),
        );
        return;
      }
      if (name !== "Invoices")
        paymentTotal(
          root,
          name,
          rows.reduce(
            (n, i) =>
              n +
              (name === "Pending Payments"
                ? balance(i)
                : Number(i.amount) - balance(i)),
            0,
          ),
        );
      table(
        root,
        ["ID", "Room", "Name", "Phone", "Amount", "Action", "Details"],
        rows.map((i) => {
          let c = customer(i.customer);
          return [
            c.id,
            c.room,
            c.name,
            c.phone,
            money(
              name === "Pending Payments"
                ? balance(i)
                : name === "Received Payments"
                  ? Number(i.amount) - balance(i)
                  : i.amount,
            ),
            name === "Pending Payments"
              ? btn("Mark", () => mark(i))
              : balance(i) === 0
                ? "Paid"
                : name === "Received Payments"
                  ? "Partially Paid"
                  : "Unpaid",
            btn("View Details", () => invoiceView(i)),
          ];
        }),
        true,
      );
      return;
    }
    if (name === "Change Approval") return changeApproval(root);
    if (name === "Deactivation") {
      const upcoming = arr("Change Requests").filter(
        (r) =>
          r.type === "Subscription" &&
          ["Pending", "Scheduled"].includes(r.status) &&
          arr("Subscriptions").some((s) => s.id === r.record && scope(s)),
      );
      table(
        root,
        ["Name", "Last Active Date", "Status", "Reason"],
        upcoming.map((r) => [
          r.name,
          r.date,
          r.status === "Scheduled"
            ? "Scheduled Deactivation"
            : "Pending Approval",
          r.remarks,
        ]),
      );
      const rows = deactivated();
      compact(
        root,
        "Total Deactivated Customers: " +
          new Set(
            rows
              .filter((r) => r.type === "Subscription")
              .map(
                (r) =>
                  arr("Subscriptions").find((s) => s.id === r.record)
                    ?.customer || r.record,
              ),
          ).size,
      );
      table(
        root,
        ["Name", "Type", "Date", "Reason"],
        rows.map((r) => [r.name, r.type, r.date, r.remarks]),
      );
      return;
    }
    if (name === "Expenses") {
      expenseForm(
        root,
        arr("Businesses")
          .filter(masterActive)
          .map((x) => x.name)
          .filter((b) => !$("business").value || b === $("business").value),
        arr("Vendors"),
        (b, v) =>
          save(() => {
            const e = normalizeExpense(db, b, v, "Owner", uid());
            arr("Expenses").push(e);
            audit("Expense added", e.id);
          }),
      );
      expenseList(root);
      return;
    }
    if (name === "Dashboard") return renderOverview(root, dashboardContext());
    if (name === "Reports") {
      reportPanel(root);
      return;
    }
  }

  function menuManager(root) {
    let b = pick(biz(), "Select business");
    b.value = menuBusiness || $("business").value;
    root.append(b);
    let area = el("div");
    root.append(area);
    b.onchange = () => {
      menuBusiness = b.value;
      draw();
    };
    menuBusiness = b.value;
    function draw() {
      area.replaceChildren();
      let business = b.value;
      if (!business) return;
      let categories = () => [
        ...new Set([
          ...arr("Menu Categories")
            .filter((x) => x.business === business)
            .map((x) => x.name),
          ...arr("Restaurant Menu")
            .filter((x) => x.business === business)
            .map((x) => x.category)
            .filter(Boolean),
        ]),
      ];
      area.append(el("h3", "Categories"));
      form(
        area,
        [F("name", "Category Name")],
        (v) =>
          save(() => {
            if (categories().includes(v.name.trim()))
              throw Error("Category exists");
            arr("Menu Categories").push({
              id: uid(),
              business,
              name: v.name.trim(),
            });
          }),
        "Add Category",
      );
      area.append(el("h3", "Add Single Item"));
      form(
        area,
        [
          F("name", "Item Name"),
          F("category", "Category", "select", categories()),
          F("unit", "Portion / Unit"),
          N("amount", "Price ₹"),
        ],
        (v) =>
          save(() => {
            if (
              arr("Restaurant Menu").some(
                (x) =>
                  x.business === business &&
                  x.name.toLowerCase() === v.name.toLowerCase() &&
                  x.unit === v.unit,
              )
            )
              throw Error("Duplicate item");
            arr("Restaurant Menu").push({
              ...v,
              id: uid(),
              business,
              amount: Number(v.amount),
              status: "Active",
            });
          }),
        "Add Item",
      );
      area.append(el("h3", "Bulk Menu Upload (CSV)"));
      area.append(
        btn("Download Template", () =>
          csv("menu-template", [
            { name: "Tea", category: "Beverages", unit: "150 ml", amount: 20 },
          ]),
        ),
      );
      let file = el("input");
      file.type = "file";
      file.accept = ".csv";
      area.append(
        file,
        btn("Import CSV", async () => {
          if (!file.files[0]) return alert("Select CSV");
          try {
            let text = (await file.files[0].text()).replace(/^\uFEFF/, "");
            let rows = parseMenuCsv(text);
            await save(() => {
              let seen = new Set(
                arr("Restaurant Menu")
                  .filter((x) => x.business === business)
                  .map((x) => x.name.toLowerCase() + "|" + x.unit),
              );
              for (let r of rows) {
                let key = r.name.toLowerCase() + "|" + r.unit;
                if (seen.has(key) || !categories().includes(r.category))
                  throw Error("Duplicate item or missing category: " + r.name);
                seen.add(key);
                arr("Restaurant Menu").push({
                  ...r,
                  business,
                  id: uid(),
                  status: "Active",
                });
              }
            });
          } catch (e) {
            alert(e.message);
          }
        }),
      );
      table(
        area,
        ["Item", "Category", "Portion", "Price", "Action"],
        arr("Restaurant Menu")
          .filter((x) => x.business === business)
          .map((x) => [
            x.name,
            x.category,
            x.unit,
            money(x.amount),
            btn("Edit", () => {
              area.replaceChildren();
              form(
                area,
                [
                  F("name", "Item Name", "text", [], x.name),
                  F("category", "Category", "select", categories(), x.category),
                  F("unit", "Portion", "text", [], x.unit),
                  F("amount", "Price", "number", [], x.amount),
                ],
                (v) =>
                  save(() => Object.assign(x, v, { amount: Number(v.amount) })),
                "Save Item",
              );
            }),
          ]),
      );
    }
    draw();
  }
  function parseMenuCsv(text) {
    let rows = [],
      row = [],
      cell = "",
      quoted = false;
    for (let i = 0; i < text.length; i++) {
      let c = text[i];
      if (c === '"') {
        if (quoted && text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = !quoted;
      } else if (!quoted && (c === "," || c === "\n")) {
        row.push(cell.trim());
        cell = "";
        if (c === "\n") {
          rows.push(row);
          row = [];
        }
      } else if (c !== "\r" || quoted) cell += c;
    }
    if (quoted) throw Error("Invalid CSV");
    if (cell || row.length) {
      row.push(cell.trim());
      rows.push(row);
    }
    let h = rows.shift();
    if (
      !h ||
      !["name", "category", "unit", "amount"].every((k) => h.includes(k))
    )
      throw Error("Use template headers");
    return rows
      .filter((r) => r.some(Boolean))
      .map((r) => {
        let x = Object.fromEntries(h.map((k, i) => [k, r[i] || ""]));
        if (
          !x.name ||
          !x.category ||
          !x.unit ||
          x.amount === "" ||
          !Number.isFinite(Number(x.amount)) ||
          Number(x.amount) < 0
        )
          throw Error("Invalid menu row");
        return {
          name: x.name,
          category: x.category,
          unit: x.unit,
          amount: Number(x.amount),
        };
      });
  }

  function masterActive(r) {
    return isActive(r);
  }
  const masterKinds = ["Business", "Package", "Property", "Vendor", "Category"];
  function masterHome(root) {
    const g = el("div");
    g.className = "cards";
    for (const k of masterKinds) {
      const b = btn(k + " Management", () => masterList(k));
      b.className = "tile";
      b.style.color = "#b65300";
      g.append(b);
    }
    root.append(g);
  }
  async function ownerProfile(root) {
    try {
      const p = await api("/api/owner-profile");
      if (selectedNav !== "Profile") return;
      tenantCard(root, "Owner Information", [
        ["Owner Name", p.name || "Not configured"],
        ["Mobile Number", p.phone || "Not configured"],
        ["Email Address", p.email || "Not configured"],
      ]);
    } catch (e) {
      root.append(el("p", "Unable to load owner profile"));
    }
  }
  function masterList(k) {
    const root = base(k + " Management");
    root.append(
      btn("Master Management", () => show("Master Management")),
      btn("Add " + k, () => masterForm(k), true),
    );
    const search = el("input");
    search.placeholder = "Search " + k;
    root.append(search);
    const area = el("div");
    root.append(area);
    function draw() {
      area.replaceChildren();
      const rows = arr(types[k]).filter((r) =>
        [r.name, r.business, r.category, r.status]
          .join(" ")
          .toLowerCase()
          .includes(search.value.toLowerCase()),
      );
      table(
        area,
        [
          "Name",
          "Business",
          "Category / Type",
          ...(k === "Package" ? ["Price", "Duration"] : []),
          "Status",
          "Action",
        ],
        rows.map((r) => [
          r.name,
          r.business || "—",
          r.category || "—",
          ...(k === "Package" ? [money(r.amount), r.days + " days"] : []),
          r.status || "Active",
          masterRowActions(k, r),
        ]),
      );
      const pending = arr("Pending Entries").filter((r) => r.type === k);
      area.append(el("h3", "Pending Entries"));
      table(
        area,
        ["Name", "Status", "Action"],
        pending.map((r) => [
          r.name,
          r.status,
          k === "Package"
            ? (() => {
                const a = el("div");
                a.className = "actions";
                a.append(
                  btn("View Details", () => review(r)),
                  btn("Edit", () => pendingEdit(r)),
                  btn("Delete", () => pendingDelete(r)),
                );
                return a;
              })()
            : btn("View Details", () => review(r)),
        ]),
      );
    }
    search.oninput = draw;
    draw();
  }
  function masterRowActions(k, r) {
    const a = el("div");
    a.className = "actions";
    a.append(btn("View Details", () => masterDetails(k, r)));
    if (k === "Package" && masterActive(r))
      a.append(
        btn("Edit", () => masterForm(k, r)),
        btn("Delete", () => packageDelete(r)),
      );
    return a;
  }
  function packageDelete(r) {
    const root = base("Delete Package");
    tenantCard(root, r.name, [
      ["Business", r.business],
      ["Price", money(r.amount)],
      ["Duration", r.days + " days"],
    ]);
    root.append(
      el(
        "p",
        "This archives the package for new subscriptions. Existing subscriptions, invoices and payments are retained. Owner approval is required.",
      ),
    );
    form(
      root,
      [F("reason", "Reason for deletion")],
      (v) =>
        save(() =>
          masterRequest("Package", r, "Master Deactivate", v.reason, []),
        ),
      "Submit Delete Request",
    );
  }
  function packagePending(r, exclude) {
    const match = (x) => x?.business === r.business && x?.package === r.name;
    return (
      arr("Pending Entries").some(
        (x) =>
          ["Configuration Pending", "Awaiting Approval"].includes(x.status) &&
          match(x.config),
      ) ||
      arr("Change Requests").some(
        (x) =>
          x.id !== exclude &&
          ((x.status === "Scheduled" &&
            x.scheduledTransfer &&
            (match(x.scheduledTransfer.next) ||
              match(x.scheduledTransfer.source))) ||
            (x.status === "Pending" &&
              (match(x.config) ||
                (x.type === "Subscription Edit" &&
                  (() => {
                    const t = arr("Subscriptions").find(
                      (t) => t.id === x.record,
                    );
                    return (
                      match(t) ||
                      match({
                        ...t,
                        ...Object.fromEntries(
                          (x.changes || []).map((c) => [c.field, c.next]),
                        ),
                      })
                    );
                  })())))),
      )
    );
  }
  function masterFields(k, r = {}) {
    const f = (n, l, t = "text", required = true) =>
      F(n, l, t, [], r[n] ?? "", required);
    const fs = [f("name", k + " Name")];
    if (["Business", "Vendor", "Property"].includes(k))
      fs.push(
        f("phone", "Mobile Number", "tel", false),
        f("email", "Email", "email", false),
        f("address", "Address", "text", false),
      );
    if (k === "Business") fs.push(f("region", "Region", "text", false));
    if (["Package", "Vendor", "Category"].includes(k))
      fs.push(
        F(
          "business",
          "Business",
          "select",
          arr("Businesses")
            .filter(masterActive)
            .map((x) => x.name),
          r.business || "",
        ),
      );
    if (k === "Category")
      fs.push(
        F(
          "category",
          "Category Type",
          "select",
          ["Business", "Package", "Property", "Vendor", "Expense", "Menu"],
          r.category || "",
        ),
      );
    else fs.push(f("category", "Category / Type"));
    if (k === "Package")
      fs.push(
        f("amount", "Price (₹)", "number"),
        f("days", "Duration in days", "number"),
        f("services", "Included Services"),
      );
    fs.push(f("remarks", "Remarks", "text", false));
    return fs;
  }
  function masterValidate(k, v, id) {
    if (!String(v.name || "").trim() || !String(v.category || "").trim())
      throw Error("Name and category required");
    if (
      ["Package", "Vendor", "Category"].includes(k) &&
      !arr("Businesses").some((b) => b.name === v.business && masterActive(b))
    )
      throw Error("Select active business");
    if (
      k === "Package" &&
      (!Number.isFinite(Number(v.amount)) ||
        Number(v.amount) <= 0 ||
        !Number.isInteger(Number(v.days)) ||
        Number(v.days) <= 0 ||
        !String(v.services || "").trim())
    )
      throw Error("Invalid package");
    const norm = (x) =>
      String(x ?? "")
        .trim()
        .toLowerCase();
    const same = (x) =>
      x.id !== id &&
      norm(x.name) === norm(v.name) &&
      (!v.business || norm(x.business) === norm(v.business)) &&
      (k !== "Category" || norm(x.category) === norm(v.category));
    if (
      arr(types[k]).some(same) ||
      arr("Pending Entries").some((x) => x.type === k && same(x))
    )
      throw Error("Duplicate name");
  }
  function masterForm(k, r) {
    const root = base((r ? "Edit " : "Add ") + k);
    root.append(btn("Back to list", () => masterList(k)));
    const fs = masterFields(k, r);
    if (r) fs.push(F("reason", "Reason for Change"));
    form(
      root,
      fs,
      (v) =>
        save(() => {
          const reason = v.reason;
          delete v.reason;
          v.name = v.name.trim();
          masterValidate(k, v, r?.id);
          if (k === "Package") {
            v.amount = Number(v.amount);
            v.days = Number(v.days);
          }
          if (r) {
            if (!reason?.trim()) throw Error("Reason required");
            const changes = Object.keys(v)
              .filter((f) => String(r[f] ?? "") !== String(v[f]))
              .map((field) => ({ field, old: r[field] ?? "", next: v[field] }));
            if (!changes.length) throw Error("No changes");
            masterRequest(k, r, "Master Edit", reason, changes);
          } else {
            const n = {
              ...v,
              id: uid(),
              type: k,
              status: "Configuration Pending",
              createdAt: today(),
              createdBy: "Owner",
            };
            n.entrySourceId = n.id;
            arr("Pending Entries").push(n);
            audit("Entry created", n.id);
            arr("History").at(-1).entrySnapshot = structuredClone(n);
          }
        }),
      r ? "Submit Change Request" : "Create Entry",
    );
  }
  function masterDetails(k, r) {
    const root = base(k + " Details");
    root.append(btn("Back to list", () => masterList(k)));
    const fields = masterFields(k, r).map((f) => [
      f.label,
      f.name === "amount" ? money(r[f.name]) : r[f.name],
    ]);
    tenantCard(root, r.name, [
      ["ID", r.id],
      ["Status", r.status || "Active"],
      ["Created Date", r.createdAt],
      ["Activation Date", r.activationDate],
      ["Deactivation Date", r.deactivatedAt],
      ...fields,
    ]);
    root.append(btn("Edit Details", () => masterForm(k, r), true));
    if (masterActive(r))
      root.append(
        btn("Deactivate", () => {
          const a = base("Deactivate " + k);
          form(
            a,
            [F("reason", "Reason")],
            (v) =>
              save(() =>
                masterRequest(k, r, "Master Deactivate", v.reason, []),
              ),
            "Submit Change Request",
          );
        }),
      );
    root.append(el("h3", "Change History"));
    table(
      root,
      ["Date", "Type", "Reason", "Status", "Action"],
      arr("Change Requests")
        .filter((x) => x.record === r.id)
        .map((x) => [
          x.date,
          x.type,
          x.remarks,
          x.status,
          btn("View Details", () => changeDetails(x)),
        ]),
    );
  }
  function masterRequest(k, r, type, reason, changes) {
    if (!reason?.trim()) throw Error("Reason required");
    if (
      arr("Change Requests").some(
        (x) => x.record === r.id && x.status === "Pending",
      )
    )
      throw Error("Request already pending");
    arr("Change Requests").push({
      id: uid(),
      record: r.id,
      name: r.name,
      business: r.business || "",
      masterKind: k,
      type,
      changes,
      date: today(),
      remarks: reason.trim(),
      status: "Pending",
      requestedBy: "Owner",
    });
    audit(type + " requested", r.id);
  }
  function applyMasterChange(req) {
    const k = req.masterKind;
    if (!masterKinds.includes(k)) throw Error("Invalid master type");
    const r = arr(types[k]).find((x) => x.id === req.record);
    if (!r) throw Error("Record missing");
    if (req.type === "Master Deactivate") {
      if (k === "Package" && packagePending(r, req.id))
        throw Error(
          "Resolve active pending subscription or scheduled transfer requests before deleting this package",
        );
      if (
        k === "Business" &&
        arr("Subscriptions").some(
          (x) =>
            x.business === r.name &&
            x.status !== "Deactivated" &&
            x.end >= today(),
        )
      )
        throw Error("Close active subscriptions before deactivating business");
      r.status = "Deactivated";
      r.deactivatedAt = today();
      return;
    }
    const allowed = masterFields(k, r).map((f) => f.name);
    if (
      !req.changes?.length ||
      req.changes.some(
        (x) =>
          !allowed.includes(x.field) ||
          String(r[x.field] ?? "") !== String(x.old),
      )
    )
      throw Error("Stale or invalid change");
    const next = {
      ...r,
      ...Object.fromEntries(req.changes.map((x) => [x.field, x.next])),
    };
    if (next.name !== r.name || next.business !== r.business) {
      const linked = Object.entries(db).some(
        ([section, rows]) =>
          !["History", "Change Requests"].includes(section) &&
          Array.isArray(rows) &&
          rows.some(
            (x) =>
              x.id !== r.id &&
              ((k === "Business" &&
                (x.business === r.name || x.config?.business === r.name)) ||
                (k === "Package" &&
                  ((x.business === r.business && x.package === r.name) ||
                    (x.config?.business === r.business &&
                      x.config?.package === r.name))) ||
                (k === "Property" && x.property === r.name) ||
                (k === "Vendor" && x.vendor === r.id) ||
                (k === "Category" && x.category === r.name)),
          ),
      );
      if (linked && !(k === "Package" && next.business === r.business))
        throw Error(
          "Linked records exist. Name or business cannot be changed safely.",
        );
      if (
        k === "Package" &&
        next.business === r.business &&
        next.name !== r.name
      ) {
        if (packagePending(r, req.id))
          throw Error(
            "Resolve active pending subscription or scheduled transfer requests for this package before renaming",
          );
      }
    }
    masterValidate(k, next, r.id);
    if (
      k === "Package" &&
      next.business === r.business &&
      next.name !== r.name
    ) {
      for (const t of arr("Subscriptions"))
        if (
          t.business === r.business &&
          t.package === r.name &&
          t.status !== "Deactivated" &&
          t.end >= today()
        )
          t.package = next.name;
    }
    Object.assign(r, next);
  }

  function subscriptionEnd(s) {
    return (
      s.deactivationDate ||
      s.deactivatedAt ||
      (s.renewal === "Yes" || s.end === "9999-12-31" ? "" : s.end) ||
      ""
    );
  }
  const invoiceFields = {
    address: "Business address / contact",
    property: "Property / room",
    activation: "Subscription activation date",
    history: "Payment history",
    remarks: "Invoice remarks",
    footer: "Terms / payment instructions",
    logo: "Business logo",
  };
  function invoiceMarkup(i, v = {}, sample = false) {
    const c = sample
        ? {
            name: "Sample Customer",
            id: "SAMPLE",
            property: "Sample Property",
            room: "201",
          }
        : customer(i.customer),
      sub = sample
        ? { start: "2026-12-01" }
        : arr("Subscriptions").find((s) => s.id === i.subscription) || {},
      p = sample
        ? [
            {
              date: "2026-12-05",
              mode: "UPI",
              reference: "Sample",
              amount: 2000,
            },
          ]
        : arr("Payments").filter((p) => p.invoice === i.id),
      received = sample ? 2000 : paidAmount(i),
      due = sample ? 3000 : Math.max(0, balance(i)),
      e = esc,
      visible = (k) => v.fields?.[k] !== false,
      layout = ["Classic", "Premium", "Minimal"].includes(v.layout)
        ? v.layout
        : "Classic";
    const logo =
      visible("logo") && validEvidence(v.logo || "")
        ? '<img class="invlogo" src="' + e(v.logo) + '" alt="Business logo">'
        : "";
    const issuer =
      "<div>" +
      logo +
      "<h1>" +
      e(v.heading || i.business) +
      "</h1>" +
      (visible("address")
        ? "<p>" + e(v.address || "") + " " + e(v.contact || "") + "</p>"
        : "") +
      (v.taxId ? "<p>GSTIN: " + e(v.taxId) + "</p>" : "") +
      "</div>";
    const status = due === 0 ? "PAID" : received > 0 ? "PARTIAL" : "PENDING";
    const meta =
      '<div class="invmeta"><h2>INVOICE</h2><strong>' +
      e(i.number || i.id) +
      '</strong><p class="invstatus">' +
      status +
      "</p><p>Invoice date: " +
      e(i.date || "—") +
      "</p><p>Due date: " +
      e(i.dueDate || "—") +
      "</p></div>";
    return (
      '<article class="invpaper ' +
      layout.toLowerCase() +
      '">' +
      (sample
        ? '<p class="sample">SAMPLE PREVIEW — NOT A REAL INVOICE</p>'
        : "") +
      "<header>" +
      (layout === "Minimal" ? meta + issuer : issuer + meta) +
      '</header><section class="invbill"><div><h3>Bill to</h3><strong>' +
      e(c.name || "—") +
      "</strong><p>Customer ID: " +
      e(c.id || i.customer || "—") +
      "</p>" +
      (visible("property")
        ? "<p>Property / room: " +
          e(c.property || "—") +
          " / " +
          e(c.room || "—") +
          "</p>"
        : "") +
      "</div><div><h3>Subscription</h3>" +
      (visible("activation")
        ? "<p>Activation: " + e(sub.start || "—") + "</p>"
        : "") +
      "<p>Billing period: " +
      e(i.start || "—") +
      " – " +
      e(i.end || "—") +
      "</p></div></section><table><thead><tr><th>Service / package</th><th>Billing period</th><th>Amount</th></tr></thead><tbody><tr><td>" +
      e(i.package || "Subscription") +
      "</td><td>" +
      e(i.start || "—") +
      " – " +
      e(i.end || "—") +
      "</td><td>" +
      e(money(i.amount)) +
      '</td></tr></tbody></table><section class="invtotals"><p>Invoice total <strong>' +
      e(money(i.amount)) +
      "</strong></p><p>Received <strong>" +
      e(money(received)) +
      '</strong></p><p class="invbalance">Outstanding <strong>' +
      e(money(due)) +
      "</strong></p></section>" +
      (visible("history")
        ? "<h3>Payment history</h3><table><thead><tr><th>Date</th><th>Mode</th><th>Reference</th><th>Amount</th></tr></thead><tbody>" +
          (p.length
            ? p
                .map(
                  (x) =>
                    "<tr>" +
                    [x.date, x.mode || x.method, x.reference, money(x.amount)]
                      .map((y) => "<td>" + e(y) + "</td>")
                      .join("") +
                    "</tr>",
                )
                .join("")
            : '<tr><td colspan="4">No recorded payments</td></tr>') +
          "</tbody></table>"
        : "") +
      (visible("remarks") ? "<p>" + e(i.remarks || "") + "</p>" : "") +
      (visible("footer") ? "<footer>" + e(v.footer || "") + "</footer>" : "") +
      "<small>Powered by Zipyza</small></article>"
    );
  }
  const invoiceStyles = `.invpaper{box-sizing:border-box;background:white;color:#222;font:14px Arial,sans-serif;padding:24px;max-width:790px;margin:12px auto;border:1px solid #ddd;overflow-wrap:anywhere}.invpaper h1{font-size:25px;margin:0 0 8px}.invpaper h2{font-size:20px;margin:0 0 8px}.invpaper h3{font-size:14px;margin:12px 0 6px}.invpaper p{margin:6px 0;white-space:pre-wrap}.invpaper header,.invbill{display:flex;justify-content:space-between;gap:20px;padding:14px 0;align-items:flex-start}.invpaper header>div,.invbill>div{min-width:0;flex:1}.invmeta{text-align:right}.invpaper table{width:100%;border-collapse:collapse;margin:18px 0;font-size:13px}.invpaper th,.invpaper td{padding:9px;border-bottom:1px solid #ddd;text-align:left;white-space:normal}.invpaper th:last-child,.invpaper td:last-child{text-align:right}.invtotals{max-width:330px;margin-left:auto}.invtotals p{display:flex;justify-content:space-between;gap:12px;padding:7px}.invbalance{border-top:2px solid #222}.invstatus{font-weight:bold}.invlogo{max-width:120px;max-height:65px;object-fit:contain}.invpaper footer{border-top:1px solid #ddd;margin-top:24px;padding:12px 0;white-space:pre-wrap}.invpaper .sample{color:#a44;font-weight:bold}.invpaper.classic header{border-bottom:3px solid #b65300}.invpaper.classic th{background:#eee}.invpaper.premium header{background:#252525;color:white;padding:18px}.invpaper.premium th{background:#b65300;color:white}.invpaper.premium .invbalance{background:#f5e6d5}.invpaper.minimal header{display:block;border-bottom:1px solid #222}.invpaper.minimal .invmeta{text-align:left;margin-bottom:20px}.invpaper.minimal th{border-top:1px solid #222}.invpaper.minimal .invbill{border-bottom:1px solid #ddd}@media(max-width:480px){.invpaper{padding:10px;font-size:12px}.invpaper th,.invpaper td{padding:5px}.invpaper header,.invbill{gap:8px}.invpaper h1{font-size:18px}}`;
  function invoiceSettings(root) {
    const style = el("style");
    style.textContent = invoiceStyles;
    root.append(style);
    const select = el("select"),
      names = biz();
    select.append(...names.map((b) => new Option(b, b)));
    const label = el("label", "Business");
    label.append(select);
    root.append(label);
    const area = el("div");
    root.append(area);
    if (!names.length) {
      area.append(el("p", "Create a business first."));
      return;
    }
    const drafts = new Map();
    function draw() {
      area.replaceChildren();
      const business = select.value;
      if (!business) return;
      const saved = Object.hasOwn(db.invoiceLayouts || {}, business)
        ? db.invoiceLayouts[business]
        : {};
      const v = drafts.get(business) || {
        ...saved,
        layout: ["Classic", "Premium", "Minimal"].includes(saved.layout)
          ? saved.layout
          : "Classic",
        heading: saved.heading || business,
        fields: { ...saved.fields },
      };
      drafts.set(business, v);
      const choices = el("div");
      choices.className = "fields";
      area.append(el("h3", "Select invoice template"), choices);
      const preview = el("div");
      const sample = {
        business,
        number: "INV-SAMPLE",
        date: "2026-12-01",
        dueDate: "2026-12-05",
        start: "2026-12-01",
        end: "2026-12-31",
        package: "Monthly subscription",
        amount: 5000,
      };
      const buttons = [];
      function update() {
        preview.innerHTML = invoiceMarkup(sample, v, true);
        buttons.forEach(([b, n]) => {
          b.className = n === v.layout ? "primary" : "";
          b.setAttribute("aria-pressed", String(n === v.layout));
        });
      }
      for (const n of ["Classic", "Premium", "Minimal"]) {
        const b = btn(n, () => {
          v.layout = n;
          update();
        });
        buttons.push([b, n]);
        choices.append(b);
      }
      const fields = el("div");
      fields.className = "fields";
      area.append(fields);
      for (const [k, title] of [
        ["heading", "Business heading"],
        ["address", "Address"],
        ["contact", "Contact"],
        ["taxId", "GSTIN (if applicable)"],
        ["footer", "Terms / payment instructions"],
      ]) {
        const l = el("label", title),
          input = el(k === "footer" || k === "address" ? "textarea" : "input");
        input.value = v[k] || "";
        input.maxLength = 2000;
        input.oninput = () => {
          v[k] = input.value;
          update();
        };
        l.append(input);
        fields.append(l);
      }
      const file = el("input");
      file.type = "file";
      file.accept = "image/png,image/jpeg,image/webp";
      const fl = el("label", "Business logo (optional, max 100 KB)");
      fl.append(file);
      fields.append(
        fl,
        btn("Remove logo", () => {
          v.logo = "";
          file.value = "";
          update();
        }),
      );
      file.onchange = () => {
        const f = file.files[0];
        if (!f) return;
        if (
          f.size > 102400 ||
          !["image/png", "image/jpeg", "image/webp"].includes(f.type)
        ) {
          alert("Choose PNG, JPEG or WebP up to 100 KB");
          file.value = "";
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          v.logo = String(reader.result);
          if (select.value === business) update();
        };
        reader.readAsDataURL(f);
      };
      area.append(el("h3", "Optional fields"));
      const toggles = el("div");
      toggles.className = "fields";
      for (const [k, title] of Object.entries(invoiceFields)) {
        const l = el("label"),
          cb = el("input");
        cb.type = "checkbox";
        cb.checked = v.fields[k] !== false;
        cb.style.width = "auto";
        cb.onchange = () => {
          v.fields[k] = cb.checked;
          update();
        };
        l.append(cb, document.createTextNode(" " + title));
        toggles.append(l);
      }
      area.append(
        toggles,
        btn(
          "Save invoice layout",
          () => {
            if (!v.heading.trim()) return alert("Business heading is required");
            save(() => {
              db.invoiceLayouts = {
                ...(db.invoiceLayouts || {}),
                [business]: structuredClone(v),
              };
              audit("Invoice layout updated", business);
            });
          },
          true,
        ),
        btn("Preview / Print sample", () => openInvoice(sample, v, true)),
        el("h3", "Live sample preview"),
        preview,
      );
      update();
    }
    select.onchange = draw;
    draw();
  }
  function openInvoice(i, v, sample = false) {
    const w = window.open("", "_blank");
    if (!w) return alert("Allow popups for invoice preview");
    w.opener = null;
    w.document.write(
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
        esc(i.number || i.id) +
        "</title><style>" +
        invoiceStyles +
        '@page{size:A4;margin:12mm}body{margin:0;background:#eee}button{padding:12px;margin:12px}@media print{button{display:none}body{background:white}.invpaper{border:0;margin:0;padding:0;max-width:none;print-color-adjust:exact;-webkit-print-color-adjust:exact}.invpaper tr{break-inside:avoid}}</style></head><body><button onclick="window.print()">Print / Save PDF</button>' +
        invoiceMarkup(i, v, sample) +
        "</body></html>",
    );
    w.document.close();
  }
  function printInvoice(i) {
    openInvoice(
      i,
      Object.hasOwn(db.invoiceLayouts || {}, i.business)
        ? db.invoiceLayouts[i.business]
        : {},
    );
  }
  function staffList(root, m, rows, data, reload) {
    const card = tenantCard(root, m, [["Records", rows.length]]),
      search = el("input"),
      area = el("div");
    search.placeholder = "Search records";
    card.append(search, area);
    const fields = {
      "Received Payments": [
        "date",
        "customer",
        "business",
        "invoice",
        "amount",
        "mode",
        "adjustedAt",
      ],
      Invoices: [
        "number",
        "customer",
        "business",
        "package",
        "start",
        "end",
        "amount",
        "status",
      ],
      Expenses: [
        "date",
        "business",
        "category",
        "description",
        "amount",
        "mode",
      ],
      Vendors: ["name", "business", "category", "phone", "status"],
      "Customer Ledger": ["customer", "business", "date", "amount", "mode"],
      Reports: ["number", "business", "start", "end", "amount"],
      Deactivation: ["name", "business", "date", "status", "remarks"],
      "New Entry": ["name", "business", "room", "status"],
      "Change Approval": ["name", "business", "type", "date", "status"],
      "Daily Sales": ["date", "business", "amount", "status", "mode"],
      Menu: ["name", "business", "category", "price", "status"],
    };
    const keys = (
      fields[m] ||
      [...new Set(rows.flatMap(Object.keys))].filter(
        (k) => !["id", "proof", "config", "changes"].includes(k),
      )
    ).filter((k) => rows.some((r) => r[k] != null) || k === "number");
    const value = (r, k) =>
      k === "customer"
        ? (data.customers || []).find((c) => c.id === r.customer)?.name ||
          r.customer
        : k === "invoice"
          ? (data.invoices || []).find((i) => i.id === r.invoice)?.number ||
            r.invoice ||
            "Advance credit"
          : k === "number"
            ? r.number || r.id
            : k === "amount"
              ? money(r.amount)
              : typeof r[k] === "object"
                ? "—"
                : r[k];
    function draw() {
      area.replaceChildren();
      table(
        area,
        [
          ...keys.map((k) =>
            k.replace(/([A-Z])/g, " $1").replace(/^./, (x) => x.toUpperCase()),
          ),
          "Action",
        ],
        rows
          .filter((r) =>
            keys.some((k) =>
              String(value(r, k) ?? "")
                .toLowerCase()
                .includes(search.value.toLowerCase()),
            ),
          )
          .map((r) => [
            ...keys.map((k) => value(r, k)),
            btn("View Details", () => {
              root.replaceChildren(
                el("h2", m + " Details"),
                btn("Back to list", reload),
              );
              tenantCard(
                root,
                r.name || value(r, "customer") || m,
                keys.map((k) => [k, value(r, k)]),
              );
            }),
          ]),
        true,
      );
    }
    search.oninput = draw;
    draw();
  }

  async function start() {
    try {
      if (!identity.owner) staffInfo = await api("/api/staff/view");
      if (abort.signal.aborted) return;
      if (!identity.owner) refreshBusinesses();
      renderNavigation();
      const requested = window.location.hash.slice(1);
      const names = [...routes.keys()].filter(allowed);
      const first =
        names.find((name) => navigationId(name) === requested) || names[0];
      if (first) await navigate(first);
      else
        base("No modules assigned").append(
          el("p", "Ask the owner to assign access to a business."),
        );
    } catch (error) {
      if (!abort.signal.aborted)
        base("Workspace unavailable").append(
          el("p", error.message),
          btn("Retry", start),
        );
    }
  }
  void start();

  return () => {
    abort.abort();
    layout.removeEventListener("keydown", closeOnEscape);
    scopeControl.onchange =
      $("back").onclick =
      $("menu").onclick =
      $("shade").onclick =
        null;
  };
}
