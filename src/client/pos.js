import { PAYMENT_MODES, businessDate, money } from "../domain/model.js";
import { statusPill } from "./overview.js";

const orderTypes = ["Table Order", "Takeaway", "Cash Order"];
const paidDate = (sale) => sale.paidDate || sale.date;
const sum = (rows) =>
  rows.reduce((total, row) => total + Number(row.amount || 0), 0);

export function renderPos(root, options) {
  const {
    el,
    btn,
    table,
    form,
    field,
    canCreate,
    canSettle,
    send,
    reload,
    notify,
    data,
  } = options;
  const businessOptions = data.businesses;
  const chooser = select(el, "All businesses", businessOptions);
  if (businessOptions.includes(options.business))
    chooser.value = options.business;
  else if (businessOptions.length === 1) chooser.value = businessOptions[0];
  chooser.setAttribute("aria-label", "POS business");

  const panel = el("section");
  panel.className = "surface pos-summary";
  const filters = el("div");
  filters.className = "pos-filters";
  const today = businessDate();
  const from = dateField(el, "From", today);
  const to = dateField(el, "To", today);
  const metrics = el("div");
  metrics.className = "pos-metrics";
  const area = el("div");
  const history = el("div");
  filters.append(
    from.label,
    to.label,
    btn("Today", () => {
      from.input.value = to.input.value = today;
      summary();
    }),
  );
  panel.append(filters, metrics);
  root.append(chooser, panel, area, history);
  let type = "";
  let cart = [];

  function scoped(row) {
    return !chooser.value || row.business === chooser.value;
  }

  function summary() {
    metrics.replaceChildren();
    if (
      !from.input.value ||
      !to.input.value ||
      from.input.value > to.input.value
    ) {
      metrics.append(el("p", "Choose a valid date range"));
      return;
    }
    const included = (day) => day >= from.input.value && day <= to.input.value;
    const sales = data.sales.filter(scoped);
    for (const [label, value] of [
      ["Sales", sum(sales.filter((row) => included(row.date)))],
      [
        "Collected",
        sum(
          sales.filter(
            (row) => row.status === "Paid" && included(paidDate(row)),
          ),
        ),
      ],
      [
        "Pending",
        sum(
          sales.filter((row) => row.status === "Pending" && included(row.date)),
        ),
      ],
      [
        "Expenses",
        sum(data.expenses.filter((row) => scoped(row) && included(row.date))),
      ],
    ]) {
      const card = el("div");
      card.append(el("small", label), el("strong", money(value)));
      metrics.append(card);
    }
  }

  function renderHistory() {
    history.replaceChildren(el("h3", "POS sales history"));
    const rows = data.sales.filter(scoped).slice().reverse();
    table(
      history,
      [
        "Sale date",
        "Business",
        "Order",
        "Amount",
        "Status",
        "Paid date",
        "Action",
      ],
      rows.map((row) => {
        const actions = el("div");
        actions.className = "actions";
        actions.append(btn("Print", () => printSale(row)));
        if (row.status === "Pending" && canSettle(row.business)) {
          actions.append(
            btn(
              "Settle payment",
              () => {
                const host = el("section");
                area.replaceChildren(host);
                host.append(
                  el("h3", "Settle " + (row.reference || "POS sale")),
                  el("p", money(row.amount)),
                );
                const f = form(
                  host,
                  [
                    field("date", "Collection date", "date", [], today),
                    field("mode", "Payment method", "select", PAYMENT_MODES),
                    field(
                      "reference",
                      "Payment reference",
                      "text",
                      [],
                      "",
                      false,
                    ),
                  ],
                  async (values) => {
                    await send({ business: row.business, id: row.id, values });
                    notify("POS payment recorded");
                    await reload(chooser.value);
                  },
                  "Record payment",
                );
                f.querySelector('button[type="button"]').onclick = draw;
                f.scrollIntoView({ block: "nearest" });
              },
              true,
            ),
          );
        }
        return [
          row.date,
          row.business,
          [row.type, row.reference].filter(Boolean).join(" · "),
          money(row.amount),
          statusPill(el, row.status || "Recorded"),
          row.status === "Paid" ? paidDate(row) : "—",
          actions,
        ];
      }),
    );
  }

  function draw() {
    area.replaceChildren();
    summary();
    renderHistory();
    const business = chooser.value;
    if (!business || !canCreate(business)) return;
    const modeTabs = el("div");
    modeTabs.className = "posmodes";
    for (const next of orderTypes) {
      modeTabs.append(
        btn(
          next,
          () => {
            if (
              next !== type &&
              cart.length &&
              !window.confirm("Discard the current cart?")
            )
              return;
            if (next !== type) cart = [];
            type = next;
            draw();
          },
          type === next,
        ),
      );
    }
    area.append(modeTabs);
    if (!type) return;
    const workspace = el("div");
    workspace.className = "poslayout";
    const menuPane = el("section");
    menuPane.className = "surface";
    const bill = el("section");
    bill.className = "posbill";
    workspace.append(menuPane, bill);
    area.append(workspace);

    const inventory = data.menu.filter(
      (row) => row.business === business && row.status !== "Deactivated",
    );
    const filters = el("div");
    filters.className = "poscats";
    const find = el("input");
    find.placeholder = "Search menu";
    find.setAttribute("aria-label", "Search menu");
    const items = el("div");
    items.className = "postiles";
    let category = "";
    menuPane.append(el("h3", "Menu items"), find, filters, items);

    const title = el("h3", "Current order");
    const reference = el("input");
    reference.placeholder =
      type === "Table Order" ? "Table number" : "Order reference";
    reference.setAttribute("aria-label", reference.placeholder);
    const remarks = el("input");
    remarks.placeholder = "Remarks";
    remarks.setAttribute("aria-label", "Order remarks");
    const orderDiscount = numberInput(el, "Order discount", 0);
    const status = select(el, "Payment status", ["Paid", "Pending"]);
    const payment = select(el, "Payment method", PAYMENT_MODES);
    status.setAttribute("aria-label", "Payment status");
    payment.setAttribute("aria-label", "Payment method");
    const lines = el("div");
    const total = el("h3");
    const actions = el("div");
    actions.className = "actions";
    const ticket = btn("Print kitchen ticket", () => {
      if (!cart.length) return notify("Add a menu item first", "error");
      printSale(
        {
          business,
          items: cart,
          type,
          reference: reference.value,
          date: today,
        },
        true,
      );
    });
    let saving = false;
    const save = btn(
      "Save & print bill",
      async () => {
        if (saving) return;
        if (
          !cart.length ||
          !status.value ||
          (status.value === "Paid" && !payment.value) ||
          (type === "Table Order" && !reference.value.trim())
        ) {
          notify("Complete the order and payment details", "error");
          return;
        }
        const popup = window.open("", "_blank", "width=460,height=660");
        saving = true;
        save.disabled = true;
        try {
          const result = await send({
            business,
            values: {
              type,
              reference: reference.value,
              status: status.value,
              mode: payment.value,
              remarks: remarks.value,
              orderDiscount: orderDiscount.value,
              items: cart.map(({ id, qty, discount }) => ({
                id,
                qty,
                discount,
              })),
            },
          });
          cart = [];
          notify("POS sale saved");
          if (popup) printSale(result, false, popup);
          await reload(business);
        } catch (error) {
          popup?.close();
          notify(error.message, "error");
        } finally {
          saving = false;
          save.disabled = false;
        }
      },
      true,
    );
    actions.append(ticket, save);
    const discountLabel = el("label", "Order discount");
    discountLabel.append(orderDiscount);
    bill.append(
      title,
      reference,
      lines,
      discountLabel,
      total,
      status,
      payment,
      remarks,
      actions,
    );

    function totals() {
      const available = cart.reduce(
        (n, line) => n + Math.max(0, line.price * line.qty - line.discount),
        0,
      );
      orderDiscount.max = Math.round(available * 100) / 100;
      if (Number(orderDiscount.value) > available)
        orderDiscount.value = orderDiscount.max;
      total.textContent =
        "Total " +
        money(Math.max(0, available - Number(orderDiscount.value || 0)));
    }

    function drawCart() {
      lines.replaceChildren();
      for (const line of cart) {
        const row = el("div");
        row.className = "posline";
        const caption = el("div");
        caption.append(el("strong", line.name), el("small", money(line.price)));
        const qty = numberInput(el, line.name + " quantity", line.qty, 1);
        qty.min = "1";
        const discount = numberInput(
          el,
          line.name + " discount",
          line.discount,
        );
        qty.onchange = () => {
          line.qty = Math.max(1, Math.floor(Number(qty.value) || 1));
          line.discount = Math.min(line.discount, line.price * line.qty);
          drawCart();
        };
        discount.onchange = () => {
          line.discount = Math.max(
            0,
            Math.min(line.price * line.qty, Number(discount.value) || 0),
          );
          drawCart();
        };
        const remove = btn("×", () => {
          cart = cart.filter((item) => item !== line);
          drawCart();
        });
        remove.setAttribute("aria-label", "Remove " + line.name);
        row.append(caption, qty, discount, remove);
        lines.append(row);
      }
      totals();
    }

    function drawItems() {
      items.replaceChildren();
      for (const entry of inventory.filter(
        (row) =>
          (!category || row.category === category) &&
          String(row.name).toLowerCase().includes(find.value.toLowerCase()),
      )) {
        const item = btn(entry.name, () => {
          const line = cart.find((row) => row.id === entry.id);
          if (line) line.qty++;
          else
            cart.push({
              id: entry.id,
              name: entry.name,
              price: Number(entry.amount ?? entry.price),
              qty: 1,
              discount: 0,
            });
          drawCart();
        });
        item.append(
          el(
            "small",
            money(entry.amount ?? entry.price) + " · " + (entry.unit || "item"),
          ),
        );
        items.append(item);
      }
      if (!items.children.length)
        items.append(el("p", "No matching menu items"));
    }
    for (const name of [
      "",
      ...new Set(inventory.map((row) => row.category).filter(Boolean)),
    ]) {
      const item = btn(
        name || "All items",
        () => {
          category = name;
          for (const control of filters.children)
            control.classList.toggle("primary", control === item);
          drawItems();
        },
        !name,
      );
      filters.append(item);
    }
    find.oninput = drawItems;
    orderDiscount.oninput = totals;
    drawItems();
    drawCart();
  }

  let previous = chooser.value;
  chooser.onchange = () => {
    if (cart.length && !window.confirm("Discard the current cart?")) {
      chooser.value = previous;
      return;
    }
    previous = chooser.value;
    cart = [];
    type = "";
    draw();
  };
  from.input.onchange = to.input.onchange = summary;
  draw();
}

function numberInput(el, label, value, step = 0.01) {
  const input = el("input");
  input.type = "number";
  input.min = "0";
  input.step = String(step);
  input.value = String(value);
  input.setAttribute("aria-label", label);
  return input;
}

function dateField(el, title, today) {
  const label = el("label", title);
  const input = el("input");
  input.type = "date";
  input.value = today;
  label.append(input);
  return { label, input };
}

function select(el, title, values) {
  const select = el("select");
  select.append(
    new Option(title, ""),
    ...values.map((value) => new Option(value, value)),
  );
  return select;
}

function printSale(
  sale,
  kitchen = false,
  target = window.open("", "_blank", "width=460,height=660"),
) {
  if (!target) return window.alert("Allow popups to open the print view");
  target.opener = null;
  const doc = target.document;
  doc.title = kitchen ? "Kitchen order ticket" : "POS sales bill";
  const add = (parent, tag, text) => {
    const node = doc.createElement(tag);
    node.textContent = String(text ?? "");
    parent.append(node);
    return node;
  };
  const body = doc.body;
  body.replaceChildren();
  const style = add(
    body,
    "style",
    "body{font:14px system-ui;margin:18px;color:#151515}table{width:100%;border-collapse:collapse}td{border-bottom:1px solid #ddd;padding:7px 3px}button{margin-top:18px}@media print{button{display:none}}",
  );
  doc.head.append(style);
  add(body, "h2", sale.business);
  add(body, "h3", kitchen ? "KITCHEN ORDER TICKET" : "SALES BILL");
  add(
    body,
    "p",
    [sale.date, sale.type, sale.reference].filter(Boolean).join(" · "),
  );
  const table = add(body, "table", "");
  for (const item of sale.items || []) {
    const row = add(table, "tr", "");
    add(row, "td", item.name);
    add(row, "td", item.qty);
    if (!kitchen)
      add(
        row,
        "td",
        money(Number(item.price) * item.qty - Number(item.discount || 0)),
      );
  }
  if (!kitchen) {
    add(body, "p", "Discount " + money(sale.discount));
    add(body, "h3", "Total " + money(sale.amount));
    add(
      body,
      "p",
      [sale.status, sale.mode, sale.paidDate].filter(Boolean).join(" · "),
    );
  }
  add(body, "button", "Print").onclick = () => target.print();
  target.focus();
}
