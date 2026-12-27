import { PERMISSIONS, PERMISSION_LABELS } from "../domain/permissions.js";

export function renderStaffManagement(root, context) {
  const { el, btn, table, api, notify, businesses, live } = context;
  const start = btn("Add staff", () => showForm(), true);
  const editor = el("div");
  const tableHost = el("div");
  root.append(start, editor, tableHost);
  let list = [];
  const load = async () => {
    try {
      list = await api("/api/staff");
      if (!tableHost.isConnected) return;
      tableHost.replaceChildren();
      table(
        tableHost,
        ["Name", "Login ID", "Email", "Phone", "Status", "Action"],
        list.map((row) => {
          const controls = el("div");
          controls.className = "actions";
          controls.append(
            btn("Edit access", () => showForm(row)),
            btn(row.active ? "Disable" : "Enable", async () => {
              if (
                !window.confirm(
                  row.active
                    ? "Disable this staff account and end its sessions?"
                    : "Enable this staff account?",
                )
              )
                return;
              try {
                await api("/api/staff", {
                  method: "PUT",
                  body: { id: row.id, active: !row.active },
                });
                notify(
                  row.active ? "Staff access disabled" : "Staff access enabled",
                );
                await load();
              } catch (error) {
                notify(error.message, "error");
              }
            }),
          );
          return [
            row.name,
            row.login_id,
            row.email,
            row.phone || "—",
            row.active ? "Active" : "Disabled",
            controls,
          ];
        }),
      );
    } catch (error) {
      tableHost.replaceChildren(el("p", error.message));
    }
  };

  function showForm(row) {
    editor.replaceChildren();
    const form = el("form");
    form.append(el("h3", row ? "Edit staff access" : "Create staff account"));
    const inputs = el("div");
    inputs.className = "fields";
    function field(key, label, type, value, required = true) {
      const wrap = el("label", label);
      const input = el("input");
      input.name = key;
      input.type = type;
      input.value = value || "";
      input.required = required;
      if (key === "password") {
        input.minLength = 12;
        input.autocomplete = "new-password";
      }
      if (key === "email" && row) input.readOnly = true;
      wrap.append(input);
      inputs.append(wrap);
      return input;
    }
    field("name", "Staff name", "text", row?.name);
    field("loginId", "Staff login ID", "text", row?.login_id);
    field("email", "Email address", "email", row?.email);
    field("phone", "Phone", "tel", row?.phone, false);
    if (!row) {
      const password = field(
        "password",
        "Password (12+ characters)",
        "password",
        "",
      );
      if (live) {
        const label = el("label", "Link existing Supabase user");
        const link = el("input");
        link.type = "checkbox";
        label.append(link);
        inputs.append(label);
        const authId = field(
          "authUserId",
          "Supabase user UUID",
          "text",
          "",
          false,
        );
        authId.parentElement.hidden = true;
        authId.disabled = true;
        link.onchange = () => {
          password.parentElement.hidden = password.disabled = link.checked;
          password.required = !link.checked;
          authId.parentElement.hidden = authId.disabled = !link.checked;
          authId.required = link.checked;
        };
      }
    }
    form.append(inputs, el("h3", "Business permissions"));
    const all = el("label", "Select all businesses");
    const selectAll = el("input");
    selectAll.type = "checkbox";
    all.append(selectAll);
    form.append(all);
    const controls = [];
    for (const business of businesses) {
      const disclosure = el("details");
      disclosure.className = "settings-business";
      disclosure.append(el("summary", business));
      const label = el("label", " Include " + business + " ");
      const active = el("input");
      active.type = "checkbox";
      active.checked = Object.hasOwn(row?.plan || {}, business);
      label.append(active);
      const grid = el("div");
      grid.className = "fields";
      const permissions = Object.entries(PERMISSIONS).map(
        ([module, access]) => {
          const optionLabel = el("label", module);
          const input = el("select");
          input.setAttribute("aria-label", business + " — " + module);
          input.append(
            ...access.map(
              (level) => new Option(PERMISSION_LABELS[level], level),
            ),
          );
          input.value = row?.plan?.[business]?.[module] || "none";
          optionLabel.append(input);
          grid.append(optionLabel);
          return [module, input];
        },
      );
      const sync = () => {
        grid.hidden = !active.checked;
        if (active.checked) disclosure.open = true;
        selectAll.checked = controls.every((item) => item.active.checked);
      };
      active.onchange = sync;
      controls.push({ business, active, permissions, sync });
      disclosure.append(label, grid);
      form.append(disclosure);
      sync();
    }
    selectAll.onchange = () => {
      for (const item of controls) item.active.checked = selectAll.checked;
      for (const item of controls) item.sync();
    };
    if (!businesses.length)
      form.append(
        el(
          "p",
          "Add an active business in Master Management to assign permissions.",
        ),
      );
    const actions = el("div");
    actions.className = "actions";
    const submit = el(
      "button",
      row ? "Save permissions" : "Create staff account",
    );
    submit.type = "submit";
    submit.className = "primary";
    submit.disabled = !businesses.length;
    actions.append(
      submit,
      btn("Cancel", () => editor.replaceChildren()),
    );
    form.append(actions);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      const data = Object.fromEntries(new FormData(form));
      data.plan = Object.fromEntries(
        controls
          .filter((item) => item.active.checked)
          .map((item) => [
            item.business,
            Object.fromEntries(
              item.permissions.map(([module, control]) => [
                module,
                control.value,
              ]),
            ),
          ]),
      );
      if (row) data.id = row.id;
      try {
        await api("/api/staff", { method: row ? "PUT" : "POST", body: data });
        editor.replaceChildren();
        notify(row ? "Staff permissions saved" : "Staff account created");
        await load();
      } catch (error) {
        notify(error.message, "error");
      } finally {
        submit.disabled = false;
      }
    };
    editor.append(form);
    form.scrollIntoView({ block: "nearest" });
  }
  void load();
}

export function renderBackup(root, { el, btn, api, notify, refresh }) {
  root.append(
    el(
      "p",
      "Export workspace records and their attachments. Restore into an empty workspace.",
    ),
  );
  const controls = el("div");
  controls.className = "actions";
  const download = btn(
    "Download backup",
    async () => {
      download.disabled = true;
      try {
        const snapshot = await api("/api/backup");
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(snapshot, null, 2)], {
            type: "application/json",
          }),
        );
        const anchor = el("a");
        anchor.href = url;
        anchor.download =
          "Zipyza-workspace-" + new Date().toISOString().slice(0, 10) + ".json";
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) {
        notify(error.message, "error");
      } finally {
        download.disabled = false;
      }
    },
    true,
  );
  const file = el("input");
  file.type = "file";
  file.accept = "application/json,.json";
  file.setAttribute("aria-label", "Workspace backup file");
  const status = el("p");
  let snapshot;
  const restore = btn("Restore workspace", async () => {
    if (
      !snapshot ||
      !window.confirm("Restore these records into the empty workspace?")
    )
      return;
    restore.disabled = true;
    try {
      await api("/api/backup", { body: snapshot });
      notify("Workspace backup restored");
      await refresh();
    } catch (error) {
      notify(error.message, "error");
      restore.disabled = false;
    }
  });
  restore.disabled = true;
  file.onchange = async () => {
    snapshot = undefined;
    restore.disabled = true;
    status.textContent = "";
    const selected = file.files[0];
    if (!selected) return;
    if (selected.size > 32 * 1024 * 1024)
      return notify("Backup must be under 32 MB", "error");
    try {
      const data = JSON.parse(await selected.text());
      const workspace = data.data || data;
      if (!Array.isArray(workspace.Businesses))
        throw Error("Select a Zipyza workspace backup");
      snapshot = data;
      const count = Object.values(workspace)
        .filter(Array.isArray)
        .reduce((n, rows) => n + rows.length, 0);
      status.textContent =
        workspace.Businesses.length + " businesses · " + count + " records";
      restore.disabled = false;
    } catch (error) {
      notify(error.message, "error");
    }
  };
  controls.append(download, file, restore);
  root.append(controls, status);
}
