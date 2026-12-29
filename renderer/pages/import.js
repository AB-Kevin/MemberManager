"use strict";

const IMPORT_FIELD_LABELS = {
  name: "Name",
  orgName: "Organization",
  email: "Email address",
  addressLine1: "Address",
  addressLine2: "Address 2",
  city: "City",
  state: "State",
  zip: "ZIP",
  household: "Address (moved, or joined someone at the same address)",
  memberId: "Member ID",
  memberStatus: "Member status",
  fields: "Fields",
};

// The mapping choice that makes a new field from the column.
const NEW_FIELD = "__new-field__";

// Remembers which newsletters were ticked last time for each kind of source
// -- just a convenience, so it's fine if storage isn't available.
function rememberedPublications(kind) {
  try {
    return JSON.parse(localStorage.getItem(`import.publications.${kind}`) || "null");
  } catch {
    return null;
  }
}
function rememberPublications(kind, ids) {
  try {
    localStorage.setItem(`import.publications.${kind}`, JSON.stringify(ids));
  } catch {
    // not available; nothing to remember
  }
}

window.Pages.import = {
  navAs: "contacts",
  async render(container) {
    const gf = await window.api.getGfSettings();
    // While AB Apps sets the website, this computer's own address is blank.
    const signupSite = gf.shared?.siteUrl || gf.siteUrl;
    const signupReady = !!(signupSite && gf.formId);
    const others = await window.api.migrationSources().catch(() => ({}));
    let fundTrackInfo = await window.api.fundTrackStatus().catch(() => null);
    const initialMode = window.__importMode === "org" ? "org" : "person";
    window.__importMode = null;
    let source = null; // { kind: "file", filePath }, { kind: "signup", includeImported } or { kind: "formtracker", folder }
    let preview = null;
    let mapping = {};
    let planRequest = 0;
    let planTimer = null;
    let lastPlan = null;

    container.innerHTML = `
      <h1>Import</h1>
      <p class="subtitle">Bring in a CSV or Excel file (the membership software's export, say), the signups from the website's signup form, or FormTracker's contacts.
        People already on the list are updated instead of added twice, and anyone who might be a duplicate is flagged on the Duplicates page.
        Any column can go into one of your fields, or become a new one. <a href="#" id="back-link">Back to the member list</a></p>
      <div class="panel fundtrack-panel" id="fundtrack-panel"></div>
      <div class="import-sources">
        <div class="panel">
          <h2 style="margin-top:0">A spreadsheet</h2>
          <button class="btn" id="pick-file-btn" type="button">Choose file…</button>
          <p class="hint">CSV or Excel. The first row should be the column headings.</p>
        </div>
        <div class="panel">
          <h2 style="margin-top:0">The signup form</h2>
          ${
            signupReady
              ? `<button class="btn" id="signup-btn" type="button">Get new signups</button>
                 <label class="check-label" style="margin-top:8px"><input type="checkbox" id="include-imported" /> Include signups already imported</label>
                 <p class="hint">From "${escapeHtml(gf.formTitle || `form ${gf.formId}`)}" on ${escapeHtml(signupSite)}.
                   ${gf.lastImportedEntryId ? "Only signups since the last import, unless you tick the box." : "Nothing imported from it yet."}</p>`
              : `<p class="hint">Connect the Gravity Forms signup form in <a href="#" id="gf-settings-link">Settings</a> first.</p>`
          }
        </div>
        <div class="panel">
          <h2 style="margin-top:0">FormTracker's contacts</h2>
          ${
            others.formTracker
              ? `<button class="btn" id="formtracker-btn" type="button">Bring in ${plural(others.formTracker.people, "contact")}</button>
                 <p class="hint">Matched to members by Member ID. Its extra columns (Over 65, say) can become fields. FormTracker's own list isn't changed.</p>`
              : `<button class="btn secondary" id="formtracker-pick-btn" type="button">Choose FormTracker's folder…</button>
                 <p class="hint">FormTracker's data isn't in the AB Apps folder${others.formTracker === null ? " on this computer" : ""}. Choose the folder it uses (Settings → Data location in FormTracker).</p>`
          }
        </div>
      </div>
      <p id="source-name" class="hint"></p>
      <div id="mapping-area"></div>
    `;

    // ---- FundTrack's exports ----
    // A set import rather than one to map: households through the membership
    // export's set-up, then everyone in them, then the churches (main.js,
    // "FundTrack's exports").
    const shortDate = (iso) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString() : "");
    function renderFundTrack() {
      const panel = qs("#fundtrack-panel", container);
      const info = fundTrackInfo;
      const found = info?.found || {};
      const names = { groups: "MemberGroups", individuals: "MemberIndividuals", orgs: "MemberOrganizations", contacts: "MemberOrganizationContacts", addresses: "MemberOrganizationAddresses" };
      const dated = (f) => `${shortDate(f.date)}${f.dateFrom === "saved" ? ", when it was saved" : ""}`;
      // Each table's file: the newest (by the date in its name, or when it
      // was saved), or one chosen here. Any name works -- files are told
      // apart by their columns.
      const fileChoice = (key, name) => {
        const mine = (info.files || []).filter((f) => f.table === key);
        const needed = key === "groups" || key === "individuals";
        if (!mine.length) return `<tr><th>${name}</th><td class="hint">No file with its columns${needed ? " — needed" : ""}</td></tr>`;
        const auto = found[key] && !found[key].chosen ? found[key] : [...mine].sort((a, b) => b.date.localeCompare(a.date))[0];
        return `<tr><th>${name}</th><td><select data-ft-table="${key}" aria-label="${name} file">
          <option value="" ${found[key]?.chosen ? "" : "selected"}>Newest: ${escapeHtml(auto.file)} (${dated(auto)})</option>
          ${mine.map((f) => `<option value="${escapeHtml(f.file)}" ${found[key]?.chosen && found[key].file === f.file ? "selected" : ""}>${escapeHtml(f.file)} (${dated(f)})</option>`).join("")}
        </select></td></tr>`;
      };
      const ready = found.groups && found.individuals;
      panel.innerHTML = `
        <h2 style="margin-top:0">FundTrack's exports</h2>
        <p class="hint" style="margin-top:0">Everyone in every household on every plan, with birth dates, roles and phone numbers, and the churches' codes and contacts —
          for finding anyone on the Find, Lists and Near ZIP pages. Households already on the list are matched by Member ID and updated; new ones on the
          Medical Aid &amp; Alms Plan get Our Health by mail, as with the membership export. Identity, health and case columns are never brought in.</p>
        ${
          info?.folder
            ? `<p>From <code>${escapeHtml(info.folder)}</code> <button class="btn secondary" id="ft-pick" type="button">Choose another folder…</button></p>
               ${
                 info.insideAbApps
                   ? `<p class="shared-note" style="border-color:var(--warn)"><strong>This folder is inside the AB Apps folder</strong>, so everyone it's shared with can open these files —
                      and FundTrack's exports have Social Security digits and health and case details that MemberManager never keeps. Keep them somewhere only the office's
                      managers can open, such as "AB Files - 07 Archive\exports", and choose that folder instead.</p>`
                   : ""
               }
               <table class="ft-files">${Object.entries(names).map(([key, name]) => fileChoice(key, name)).join("")}</table>
               ${info.unknown?.length ? `<p class="hint">Not recognized (no FundTrack table's columns): ${info.unknown.map(escapeHtml).join(", ")}</p>` : ""}
               ${info.ignored?.length ? `<p class="hint">Copies, used only if chosen above: ${info.ignored.map(escapeHtml).join(", ")}</p>` : ""}
               ${info.lastImport ? `<p class="hint">Last brought in ${escapeHtml(formatDate(info.lastImport.at))} by ${escapeHtml(info.lastImport.by || "someone")}, from exports dated ${shortDate(info.lastImport.dated)}.</p>` : ""}
               <div class="row"><button class="btn" id="ft-check" type="button" ${ready ? "" : "disabled"}>Check what it would do</button></div>
               <div id="ft-preview"></div>`
            : `<p class="hint">Choose the folder FundTrack's exports are saved in (usually "AB Files - 07 Archive\exports"). The files can be named anything; they're recognized by their columns.</p>
               <div class="row"><button class="btn" id="ft-pick" type="button">Choose folder…</button></div>`
        }`;
      qsa("[data-ft-table]", panel).forEach((select) =>
        select.addEventListener("change", async () => {
          try {
            fundTrackInfo = await window.api.chooseFundTrackFile(select.dataset.ftTable, select.value || null);
            renderFundTrack();
          } catch (err) {
            toast(err.message, true);
            renderFundTrack();
          }
        })
      );
      qs("#ft-pick", panel)?.addEventListener("click", async () => {
        try {
          const picked = await window.api.pickFundTrackFolder();
          if (picked) {
            fundTrackInfo = picked;
            renderFundTrack();
          }
        } catch (err) {
          toast(err.message, true);
        }
      });
      qs("#ft-check", panel)?.addEventListener("click", async (e) => {
        const btn = e.target;
        btn.disabled = true;
        btn.textContent = "Checking…";
        try {
          renderFundTrackPreview(await window.api.previewFundTrack());
        } catch (err) {
          toast(err.message, true);
        }
        btn.disabled = false;
        btn.textContent = "Check again";
      });
    }

    function renderFundTrackPreview(p) {
      const area = qs("#ft-preview", container);
      const h = p.householdStats;
      area.innerHTML = `
        <div class="stat-row" style="margin-top:12px">
          <div class="stat-card"><div class="num">${p.households.toLocaleString()}</div><div class="label">Households</div></div>
          <div class="stat-card"><div class="num">${p.people.toLocaleString()}</div><div class="label">People</div></div>
          <div class="stat-card"><div class="num">${p.churches.toLocaleString()}</div><div class="label">Churches</div></div>
        </div>
        <p class="hint">Households: ${h.added.toLocaleString()} new, ${h.updated.toLocaleString()} updated, ${h.unchanged.toLocaleString()} already up to date${
          h.inactiveStopped ? `; ${plural(h.inactiveStopped, "member")} now inactive stop getting newsletters` : ""
        }${h.ambiguous ? `; ${plural(h.ambiguous, "row")} could be more than one person on the list, and are left out` : ""}${
          p.householdsWithoutMemberId ? `; ${plural(p.householdsWithoutMemberId, "household")} with no Member ID (GroupCode) in FundTrack ${p.householdsWithoutMemberId === 1 ? "is" : "are"} left out` : ""
        }.</p>
        <p class="hint">People: ${p.peopleLinked ? `${p.peopleLinked.toLocaleString()} already linked to FundTrack; ` : ""}the rest are matched by name within their household, or added.${
          p.peopleWithoutHousehold
            ? ` ${plural(p.peopleWithoutHousehold, "person is", "people are")} in a household that isn't in the MemberGroups export, so ${p.peopleWithoutHousehold === 1 ? "is" : "are"} left out.`
            : ""
        }</p>
        ${
          p.mixedDates?.length
            ? `<p class="hint" style="color:var(--warn)">The exports are from different days (${p.mixedDates.map((d) => `${escapeHtml(d.table)} ${shortDate(d.date)}`).join(", ")}),
                so a few people or households may not line up. Export every table on the same day for the best match.</p>`
            : ""
        }
        <p class="hint">Plans: ${p.plans.map((x) => `${escapeHtml(x.name)} (${x.count.toLocaleString()})`).join(", ")}.</p>
        ${
          !p.found.orgs
            ? `<p class="hint" style="color:var(--warn)">There's no MemberOrganizations export, so the churches' details aren't updated, and church contacts and addresses aren't read.</p>`
            : (p.found.contacts ? "" : `<p class="hint" style="color:var(--warn)">There's no MemberOrganizationContacts export, so churches keep the contacts they have.</p>`) +
              (p.found.addresses ? "" : `<p class="hint" style="color:var(--warn)">There's no MemberOrganizationAddresses export, so no church addresses are filled in.</p>`)
        }
        ${fundTrackFieldsHtml(p.fieldMap)}
        <div class="row"><button class="btn" id="ft-commit" type="button">Bring it in</button></div>`;
      qsa("[data-ft-rest]", area).forEach((rest) =>
        rest.addEventListener("toggle", () => (rest.open ? restOpen.add(rest.dataset.ftRest) : restOpen.delete(rest.dataset.ftRest)))
      );
      const remapTo = async (table, header, fieldId) => {
        qsa("[data-ft-map], [data-ft-reset]", area).forEach((el) => (el.disabled = true));
        try {
          await window.api.mapFundTrackColumn(table, header, fieldId);
          renderFundTrackPreview(await window.api.previewFundTrack());
        } catch (err) {
          toast(err.message, true);
          renderFundTrackPreview(p);
        }
      };
      qsa("[data-ft-map]", area).forEach((select) => select.addEventListener("change", () => remapTo(select.dataset.ftMap, select.dataset.header, select.value)));
      qsa("[data-ft-reset]", area).forEach((link) =>
        link.addEventListener("click", (e) => {
          e.preventDefault();
          remapTo(link.dataset.ftReset, link.dataset.header, null);
        })
      );
      qs("#ft-commit", area).addEventListener("click", async (e) => {
        e.target.disabled = true;
        e.target.textContent = "Bringing it in…";
        try {
          const r = await window.api.commitFundTrack();
          toast(
            `Brought in FundTrack's exports: ${r.households.added.toLocaleString()} new households, ${r.people.added.toLocaleString()} new people ` +
              `(${r.people.updated.toLocaleString()} updated), ${r.churches.added.toLocaleString()} new churches.` +
              (r.people.noHousehold ? ` ${plural(r.people.noHousehold, "person", "people")} whose household couldn't be matched were left out.` : "")
          );
          navigate("find");
        } catch (err) {
          toast(`Import failed: ${err.message}`, true);
          e.target.disabled = false;
          e.target.textContent = "Bring it in";
        }
      });
    }
    // What the exports' columns are used for: the ones that identify or
    // connect records or fill something built in (lib/fundTrack.js, USES),
    // and the ones that go into fields. A column goes into the field with its
    // name unless another was chosen here; each table's other columns are
    // folded away below it, since there are dozens.
    const restOpen = new Set(); // the tables whose other columns are showing
    const USE_KINDS = { id: "Identifies", link: "Connects", rule: "Decides", data: "Fills" };
    const levelWord = (appliesTo) => Fields.levelLabel(appliesTo).toLowerCase();
    const GOES = {
      groups: "A person field goes on the account's head (the person with the Member ID), an address field on the head's mailing address.",
      individuals: "Each person's own fields.",
      orgs: "The church's fields.",
      contacts: "Goes with the churches. Its columns have set uses, and can't be sent to fields.",
      addresses: "Goes with the churches. Its columns have set uses, and can't be sent to fields.",
    };
    function fundTrackFieldsHtml(map) {
      if (!map) return "";
      const fieldOf = (t, id) => t.fields.find((f) => f.id === id);
      const unreadable = map.tables.flatMap((t) =>
        t.unreadable.map((u) => {
          const f = fieldOf(t, u.fieldId);
          const kind = Fields.TYPES.find((x) => x.value === f?.type)?.label || "";
          return `<li>${escapeHtml(t.name)} ${escapeHtml(u.header)}: ${plural(u.count, "value")} that ${u.count === 1 ? "doesn't" : "don't"} fit ${escapeHtml(f?.label || "its field")}, a ${escapeHtml(kind)} field
            (${u.examples.map((x) => `“${escapeHtml(x)}”`).join(", ")}), ${u.count === 1 ? "is" : "are"} left out.</li>`;
        })
      );
      const option = (f, selected) => `<option value="${escapeHtml(f.id)}" ${selected ? "selected" : ""}>${escapeHtml(f.label)} (${escapeHtml(levelWord(f.appliesTo))})</option>`;
      const examples = (samples) => `<td class="hint">${(samples || []).map(escapeHtml).join(" · ") || "(blank)"}</td>`;
      const columnRow = (t, c) => `<tr class="${c.fieldId ? "ft-mapped" : ""}">
          <td>${escapeHtml(c.header)}</td>
          <td>${c.fieldId ? `<span class="ft-kind">Field</span>` : ""}<select data-ft-map="${t.table}" data-header="${escapeHtml(c.header)}" aria-label="Field for ${escapeHtml(c.header)}">
              <option value="" ${c.fieldId ? "" : "selected"}>Not into a field</option>
              ${t.fields.map((f) => option(f, f.id === c.fieldId)).join("")}
            </select>
            ${
              c.chosen
                ? `<a href="#" class="ft-reset" data-ft-reset="${t.table}" data-header="${escapeHtml(c.header)}" title="Forget this choice; go by the column's name again">Match by name</a>`
                : c.fieldId
                ? `<span class="hint">same name</span>`
                : ""
            }</td>
          ${examples(c.samples)}
        </tr>`;
      const useRow = (u) => `<tr class="ft-mapped">
          <td>${u.headers.map(escapeHtml).join(", ")}</td>
          <td class="ft-use"><span class="ft-kind">${USE_KINDS[u.kind]}</span>${escapeHtml(u.use)}</td>
          ${examples(u.samples)}
        </tr>`;
      const rows = (html) => `<table class="mapping-table">
          <thead><tr><th>Column</th><th>How it's used</th><th>Examples</th></tr></thead>
          <tbody>${html}</tbody>
        </table>`;
      const tableHtml = (t) => {
        const mapped = t.columns.filter((c) => c.fieldId);
        const others = t.columns.filter((c) => !c.fieldId);
        const count = others.length + t.notUsed.length;
        return `
        <h3>${escapeHtml(t.name)}</h3>
        <p class="hint">${GOES[t.table] || ""}</p>
        ${rows(t.uses.map(useRow).join("") + mapped.map((c) => columnRow(t, c)).join(""))}
        ${
          count
            ? `<details class="ft-rest" data-ft-rest="${t.table}" ${restOpen.has(t.table) ? "open" : ""}>
                <summary>${others.length ? `Show ${plural(count, "column")} not going into a field` : `Show ${plural(count, "column")} not used`}</summary>
                ${others.length ? `<p class="hint">Still kept as FundTrack details, for Find and Lists.</p>${rows(others.map((c) => columnRow(t, c)).join(""))}` : ""}
                ${t.notUsed.length ? `<p class="hint"><strong>Never brought in:</strong> ${t.notUsed.map(escapeHtml).join(", ")}</p>` : ""}
              </details>`
            : ""
        }`;
      };
      return `
        <div class="ft-fields">
          ${unreadable.length ? `<ul class="preview-notes">${unreadable.join("")}</ul>` : ""}
          <h2>Columns used</h2>
          <p class="hint">What each export's columns do. A column goes into the field with the same name, unless you choose another here; your choices are kept for next time.
            To send another column to a field, open the rest of its table's columns. Add a field on the Fields page to bring a column in as one.</p>
          ${
            map.unfilled.length
              ? `<p class="hint">No column fills ${map.unfilled.map((f) => `${escapeHtml(f.label)} (${escapeHtml(levelWord(f.appliesTo))})`).join(", ")}. Choose one below if FundTrack has it.</p>`
              : ""
          }
          ${map.tables.map(tableHtml).join("")}
        </div>`;
    }

    renderFundTrack();

    qs("#back-link", container).addEventListener("click", (e) => {
      e.preventDefault();
      navigate("contacts");
    });
    qs("#gf-settings-link", container)?.addEventListener("click", (e) => {
      e.preventDefault();
      navigate("settings");
    });

    async function loadSource(next, label) {
      try {
        preview = await window.api.previewImport(next);
      } catch (err) {
        toast(`Couldn't read ${next.kind === "signup" ? "the signups" : next.kind === "formtracker" ? "FormTracker's contacts" : "that file"}: ${err.message}`, true);
        return;
      }
      source = next;
      qs("#source-name", container).textContent = label;
      mapping = { ...preview.mapping };
      renderMapping();
    }

    qs("#pick-file-btn", container).addEventListener("click", async () => {
      const picked = await window.api.pickImportFile();
      if (picked) await loadSource({ kind: "file", filePath: picked }, `Importing ${picked}`);
    });
    qs("#formtracker-btn", container)?.addEventListener("click", () =>
      loadSource({ kind: "formtracker", folder: others.formTracker.folder }, `Importing FormTracker's contacts from ${others.formTracker.folder}`)
    );
    qs("#formtracker-pick-btn", container)?.addEventListener("click", async () => {
      try {
        const picked = await window.api.pickOtherAppFolder("formTracker");
        if (picked) await loadSource({ kind: "formtracker", folder: picked.folder }, `Importing FormTracker's contacts from ${picked.folder}`);
      } catch (err) {
        toast(err.message, true);
      }
    });
    qs("#signup-btn", container)?.addEventListener("click", async () => {
      const btn = qs("#signup-btn", container);
      btn.disabled = true;
      btn.textContent = "Getting signups…";
      await loadSource({ kind: "signup", includeImported: qs("#include-imported", container).checked }, "Importing from the signup form");
      btn.disabled = false;
      btn.textContent = "Get new signups";
    });

    const mode = () => qs("#import-mode", container)?.value || initialMode;
    const tickedPublications = () => qsa(".import-pub:checked", container).map((b) => b.value);
    const pubName = (id) => preview.publications.find((p) => p.id === id)?.name || "";

    function options() {
      return {
        mode: mode(),
        publicationIds: tickedPublications(),
        sourceBatch: qs("#batch-name", container).value.trim() || preview.defaultBatchName,
        defaultCopies: qs("#default-copies", container).value.trim() || "1",
        deliveryDefault: qs("#delivery-default", container).value,
        replaceDelivery: mode() === "person" && qs("#replace-delivery", container).checked,
        newOnly: qs("#new-only", container).checked,
        // A membership export imports one plan's households (lib/membership.js).
        only: preview.membership && qs("#member-plan", container).value
          ? { column: preview.membership.planColumn, value: qs("#member-plan", container).value }
          : null,
      };
    }

    function mappedTargets() {
      return new Set(Object.values(mapping).filter(Boolean));
    }

    // In organization mode a person's name in the row is who the batch is
    // addressed to, so the name options say so.
    function targetLabel(t) {
      if (mode() !== "org") return t.label;
      return { name: "Attention (full name)", firstName: "Attention: first name", middleName: "Attention: middle name", lastName: "Attention: last name" }[t.value] || t.label;
    }

    function targetOptions(selectedValue) {
      const groups = [];
      for (const t of preview.targets) {
        const group = t.group || "";
        if (!groups.length || groups[groups.length - 1].name !== group) groups.push({ name: group, items: [] });
        groups[groups.length - 1].items.push(t);
      }
      const option = (t) => `<option value="${t.value}" ${selectedValue === t.value ? "selected" : ""}>${escapeHtml(targetLabel(t))}</option>`;
      return (
        groups.map((g) => (g.name ? `<optgroup label="${escapeHtml(g.name)}">${g.items.map(option).join("")}</optgroup>` : g.items.map(option).join(""))).join("") +
        `<optgroup label="New"><option value="${NEW_FIELD}">New field from this column…</option></optgroup>`
      );
    }

    function renderMapping() {
      const area = qs("#mapping-area", container);
      if (source.kind === "signup" && !preview.totalRows) {
        area.innerHTML = `<div class="panel"><p class="empty">No new signups since the last import.</p></div>`;
        return;
      }
      if (!preview.headers.length) {
        area.innerHTML = `<div class="panel"><p class="empty">This file doesn't have any columns to import. The first row should be the column headings.</p></div>`;
        return;
      }
      // A membership export ticks what new member households get (lib/membership.js).
      const member = preview.membership;
      const remembered = member ? member.options.publicationIds : rememberedPublications(source.kind) || [];
      area.innerHTML = `
        ${
          member
            ? `<div class="panel">
          <h2 style="margin-top:0">The membership software's household export</h2>
          <p class="hint" style="margin-top:0">Set up for it: each household's head is the person on the list, matched by Member ID (or, the first time,
            by name and email or address). A household new to the list gets the newsletters ticked below by mail; anyone already on it keeps what they get.
            An inactive household stops getting newsletters, and isn't added if it's new. Identity and health columns aren't imported.</p>
          <div class="field" style="max-width:420px">
            <label for="member-plan">Households in</label>
            <select id="member-plan">
              ${member.plans
                .map((p) => `<option value="${escapeHtml(p.name)}" ${p.name === member.options.only?.value ? "selected" : ""}>${escapeHtml(p.name)} (${plural(p.count, "household")})</option>`)
                .join("")}
            </select>
          </div>
        </div>`
            : ""
        }
        <div class="panel">
          <div class="row" style="align-items:flex-start;gap:28px">
            <div class="field">
              <label for="import-mode">Each row is</label>
              <select id="import-mode">
                <option value="person">A person</option>
                <option value="org">An organization (a church getting batches)</option>
              </select>
              <p class="hint" id="mode-hint"></p>
            </div>
            <div class="field">
              <label>This list is for</label>
              <div class="pub-checks">
                ${preview.publications
                  .map((p) => `<label class="check-label"><input type="checkbox" class="import-pub" value="${p.id}" ${remembered.includes(p.id) ? "checked" : ""} /> ${escapeHtml(p.name)}</label>`)
                  .join("")}
              </div>
              <p class="hint">Everyone in the file gets the ticked newsletters (unless their organization already gets one for them). Leave them all unticked to just update names and addresses.</p>
            </div>
          </div>
        </div>

        <div class="panel">
          <h2 style="margin-top:0">Match up the columns <span class="hint">(${source.kind === "signup" ? plural(preview.totalRows, "signup") : `${plural(preview.totalRows, "row")} in the file`})</span></h2>
          <table class="mapping-table">
            <thead><tr><th>Column in the file</th><th>Import as</th><th>Examples</th></tr></thead>
            <tbody>
              ${preview.headers
                .map(
                  (h) => `
                <tr>
                  <td>${escapeHtml(h)}</td>
                  <td>${
                    preview.sensitive.includes(h)
                      ? `<select disabled title="Identity and health information isn't kept"><option>Not kept (identity or health)</option></select>`
                      : `<select data-header="${escapeHtml(h)}" class="map-select">${targetOptions(mapping[h])}</select>
                         <div class="new-field-form" data-for="${escapeHtml(h)}" hidden></div>`
                  }</td>
                  <td class="hint">${preview.sensitive.includes(h) ? "" : (preview.samples[h] || []).map(escapeHtml).join(" · ") || "(blank)"}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
          <p class="hint">Mail and Email columns can hold anything yes/no-ish — Yes/No, X or blank, TRUE/FALSE, 1/0.
            <strong>New field from this column…</strong> adds a field for it to everyone, with this file's values.
            ${preview.sensitive.length ? `Identity and health columns (${preview.sensitive.map(escapeHtml).join(", ")}) are never kept.` : ""}</p>
        </div>

        <div class="panel">
          <h2 style="margin-top:0" id="delivery-heading">For anyone new to a ticked newsletter</h2>
          <div class="row" style="align-items:flex-start">
            <div class="field" style="flex:1;min-width:260px">
              <label for="delivery-default">How they get it</label>
              <select id="delivery-default">
                ${preview.deliveryDefaults.map((d) => `<option value="${d.value}" ${d.value === member?.options.deliveryDefault ? "selected" : ""}>${escapeHtml(d.label)}</option>`).join("")}
              </select>
              <p class="hint" id="delivery-hint"></p>
              <label class="check-label" id="replace-delivery-label"><input type="checkbox" id="replace-delivery" /> Use this for everyone in the file, replacing how they get it now</label>
              <label class="check-label" id="new-only-label"><input type="checkbox" id="new-only" ${member?.options.newOnly ? "checked" : ""} /> Only for people new to the list; leave everyone already on it as they are</label>
            </div>
            <div class="field">
              <label for="default-copies">Copies</label>
              <input type="text" id="default-copies" value="1" inputmode="numeric" style="width:90px" />
              <p class="hint" id="copies-hint"></p>
            </div>
            <div class="field" style="flex:1;min-width:220px">
              <label for="batch-name">Source</label>
              <input type="text" id="batch-name" value="${escapeHtml(preview.defaultBatchName)}" />
              <p class="hint">Shown in the Source column, so you can find everyone from this file later.</p>
            </div>
          </div>
          <p class="hint" style="margin-top:0" id="keeps-hint"></p>
        </div>

        <div class="panel">
          <h2 style="margin-top:0">What will happen</h2>
          <div id="plan-area"><p class="hint">Working it out…</p></div>
          <div class="row" style="margin-top:12px">
            <button class="btn" id="commit-import-btn" type="button" disabled>Import</button>
            <button class="btn secondary" id="cancel-import-btn" type="button">Cancel</button>
          </div>
        </div>
      `;

      qs("#import-mode", area).value = initialMode;
      const refreshTargets = () => qsa(".map-select", area).forEach((sel) => (sel.innerHTML = targetOptions(mapping[sel.dataset.header])));
      qs("#import-mode", area).addEventListener("change", () => {
        refreshTargets();
        renderOptionHints();
        schedulePlan();
      });
      qsa(".map-select", area).forEach((sel) =>
        sel.addEventListener("change", () => {
          if (sel.value === NEW_FIELD) {
            sel.value = mapping[sel.dataset.header] || "";
            openNewFieldForm(sel.dataset.header);
            return;
          }
          mapping[sel.dataset.header] = sel.value;
          renderOptionHints();
          schedulePlan();
        })
      );
      qsa(".import-pub", area).forEach((box) =>
        box.addEventListener("change", () => {
          if (!member) rememberPublications(source.kind, tickedPublications());
          schedulePlan();
        })
      );
      for (const id of ["#delivery-default", "#default-copies", "#batch-name"]) qs(id, area).addEventListener("input", schedulePlan);
      for (const id of ["#replace-delivery", "#new-only"]) {
        qs(id, area).addEventListener("change", () => {
          renderOptionHints();
          schedulePlan();
        });
      }
      qs("#member-plan", area)?.addEventListener("change", schedulePlan);
      qs("#cancel-import-btn", area).addEventListener("click", () => navigate("contacts"));
      qs("#commit-import-btn", area).addEventListener("click", commit);
      renderOptionHints();
      schedulePlan();
    }

    // Makes a field from a column, then maps the column to it. The name is
    // the column's heading and the kind is guessed from its values; both can
    // be changed first.
    function openNewFieldForm(header) {
      const form = qsa(".new-field-form", container).find((el) => el.dataset.for === header);
      if (!form) return;
      const F = window.Fields;
      const levels = mode() === "org" ? ["org"] : ["contact", "household", "org"];
      const level = mode() === "org" ? "org" : source.kind === "formtracker" ? "household" : "contact";
      const guess = preview.typeGuesses?.[header] || "text";
      form.innerHTML = `
        <input type="text" class="nf-label" maxlength="${F.MAX_LABEL}" value="${escapeHtml(header)}" aria-label="Field name" />
        <select class="nf-level" aria-label="Who it's for">${levels
          .map((l) => `<option value="${l}" ${l === level ? "selected" : ""}>For each ${F.levelLabel(l).toLowerCase()}</option>`)
          .join("")}</select>
        <select class="nf-type" aria-label="Kind">${F.TYPES.map((t) => `<option value="${t.value}" ${t.value === guess ? "selected" : ""}>${escapeHtml(t.label)}</option>`).join("")}</select>
        <button class="btn" type="button" data-nf="add">Add field</button>
        <button class="btn secondary" type="button" data-nf="cancel">Cancel</button>`;
      form.hidden = false;
      qs(".nf-label", form).select();
      qs("[data-nf=cancel]", form).addEventListener("click", () => (form.hidden = true));
      qs("[data-nf=add]", form).addEventListener("click", async () => {
        try {
          const field = await window.api.addField({ label: qs(".nf-label", form).value, appliesTo: qs(".nf-level", form).value, type: qs(".nf-type", form).value });
          preview.fields.push(field);
          preview.targets.push({ value: `field:${field.id}`, label: `${field.label} (${F.levelLabel(field.appliesTo).toLowerCase()})`, group: "Fields" });
          mapping[header] = `field:${field.id}`;
          form.hidden = true;
          qsa(".map-select", container).forEach((sel) => (sel.innerHTML = targetOptions(mapping[sel.dataset.header])));
          renderOptionHints();
          schedulePlan();
          toast(`Added the ${field.label} field.`);
        } catch (err) {
          toast(err.message, true);
        }
      });
    }

    function renderOptionHints() {
      const targets = mappedTargets();
      const mail = targets.has("sendByMail") || targets.has("delivery");
      const email = targets.has("sendByEmail") || targets.has("delivery");
      qs("#mode-hint", container).textContent =
        mode() === "org"
          ? "Each row's Organization is matched to one already on the list, or added. Its address is where batches go."
          : "A row with an organization but no person's name is taken as the organization itself.";
      qs("#delivery-default", container).disabled = mail && email;
      const replaceBox = qs("#replace-delivery", container);
      replaceBox.disabled = mode() === "org" || (mail && email);
      if (replaceBox.disabled) replaceBox.checked = false;
      qs("#replace-delivery-label", container).style.display = mode() === "org" ? "none" : "";
      const replacing = replaceBox.checked;
      // Replacing how everyone gets it and signing up only newcomers can't both be meant.
      const newOnlyBox = qs("#new-only", container);
      newOnlyBox.disabled = mode() === "org" || replacing;
      if (newOnlyBox.disabled) newOnlyBox.checked = false;
      qs("#new-only-label", container).style.display = mode() === "org" ? "none" : "";
      qs("#delivery-heading", container).textContent = replacing
        ? "For everyone in the file"
        : newOnlyBox.checked
        ? "For people new to the list"
        : "For anyone new to a ticked newsletter";
      qs("#keeps-hint", container).textContent = replacing
        ? "Everyone in the file gets the ticked newsletters this way, instead of how they get them now — except where the file has a Mail or Email column for it. " +
          "Anyone whose organization gets the newsletter as a batch is left as they are, and so is anyone without the address it takes. A blank cell never erases an address."
        : "Anyone who already gets a newsletter keeps how they get it unless the file has a column for it. A blank cell never erases what's already there.";
      qs("#delivery-hint", container).textContent =
        mode() === "org"
          ? "An organization gets a batch by mail if it has an address, otherwise by email."
          : targets.has("delivery")
          ? "The file's Mail / Email / Both column decides this, except where it's blank."
          : mail && email
          ? "The file's Mail and Email columns decide this."
          : mail
          ? "The file's Mail column decides mail; this decides email."
          : email
          ? "The file's Email column decides email; this decides mail."
          : "";
      qs("#copies-hint", container).textContent = targets.has("copies") ? "Used where the file's cell is blank." : "";
    }

    function schedulePlan() {
      clearTimeout(planTimer);
      planTimer = setTimeout(runPlan, 150);
    }

    function missingIdentity() {
      const targets = mappedTargets();
      if (mode() === "org") return !targets.has("orgName");
      return !["name", "firstName", "lastName", "orgName"].some((t) => targets.has(t));
    }

    async function runPlan() {
      const area = qs("#plan-area", container);
      const button = qs("#commit-import-btn", container);
      if (!area) return;
      if (missingIdentity()) {
        lastPlan = null;
        button.disabled = true;
        area.innerHTML = `<p class="hint" style="color:var(--warn)">${
          mode() === "org" ? "Choose which column holds the organization's name to import." : "Choose which column holds the name — Name, First/Last name, or Organization — to import."
        }</p>`;
        return;
      }
      const copiesText = qs("#default-copies", container).value.trim();
      if (copiesText && !/^\d+$/.test(copiesText)) {
        lastPlan = null;
        button.disabled = true;
        area.innerHTML = `<p class="hint" style="color:var(--warn)">Copies has to be a whole number, like 1 or 15.</p>`;
        return;
      }
      const request = ++planRequest;
      let plan;
      try {
        plan = await window.api.planImport(source, mapping, options());
      } catch (err) {
        if (request === planRequest) area.innerHTML = `<p class="hint" style="color:var(--danger)">${escapeHtml(err.message)}</p>`;
        return;
      }
      if (request !== planRequest || !document.body.contains(area)) return;
      lastPlan = plan;
      const { stats, matches } = plan;
      const total = stats.added + stats.updated + stats.orgsAdded + stats.orgsUpdated;
      button.disabled = total === 0;
      button.textContent = total ? "Import" : "Nothing to import";
      const starting = Object.entries(stats.starting || {})
        .map(([id, n]) => `${plural(n, "person", "people")} will start getting ${escapeHtml(pubName(id))}`)
        .join("; ");
      area.innerHTML = `
        <div class="stat-row">
          ${mode() === "person" ? `<div class="stat-card"><div class="num">${stats.added.toLocaleString()}</div><div class="label">New people</div></div>` : ""}
          ${mode() === "person" ? `<div class="stat-card"><div class="num">${stats.updated.toLocaleString()}</div><div class="label">People updated</div></div>` : ""}
          ${mode() === "person" ? `<div class="stat-card"><div class="num">${stats.unchanged.toLocaleString()}</div><div class="label">Already up to date</div></div>` : ""}
          ${stats.orgsAdded || mode() === "org" ? `<div class="stat-card"><div class="num">${stats.orgsAdded.toLocaleString()}</div><div class="label">New organizations</div></div>` : ""}
          ${stats.orgsUpdated || mode() === "org" ? `<div class="stat-card"><div class="num">${stats.orgsUpdated.toLocaleString()}</div><div class="label">Organizations updated</div></div>` : ""}
          ${stats.skipped ? `<div class="stat-card"><div class="num">${stats.skipped.toLocaleString()}</div><div class="label">Rows skipped</div></div>` : ""}
        </div>
        ${starting ? `<p class="hint">${starting}.</p>` : ""}
        ${stats.outsideOnly ? `<p class="hint">${plural(stats.outsideOnly, "row")} in other plans ${stats.outsideOnly === 1 ? "is" : "are"} left out.</p>` : ""}
        ${
          stats.inactiveStopped
            ? `<p class="hint" style="color:var(--warn)">${plural(stats.inactiveStopped, "member")} on the list ${stats.inactiveStopped === 1 ? "is" : "are"} inactive now and will stop getting newsletters.</p>`
            : ""
        }
        ${stats.inactiveSkipped ? `<p class="hint">${plural(stats.inactiveSkipped, "inactive member")} not on the list ${stats.inactiveSkipped === 1 ? "isn't" : "aren't"} added.</p>` : ""}
        ${
          stats.householdJoins
            ? `<p class="hint">${plural(stats.householdJoins, "person", "people")} ${stats.householdJoins === 1 ? "lives" : "live"} at an address someone else on the list already has, and will share it: one bundle for the address.</p>`
            : ""
        }
        ${
          plan.possibleDuplicates
            ? `<p class="hint" style="color:var(--warn)">${plural(plan.possibleDuplicates, "new person", "new people")} might already be on the list under another name or email. They'll be added, and listed on the Duplicates page to merge or keep.</p>`
            : ""
        }
        ${
          stats.unreadableCopies
            ? `<p class="hint" style="color:var(--warn)">${plural(stats.unreadableCopies, "row")} had something other than a number in a copies column. Those keep their current number (or ${escapeHtml(options().defaultCopies)}, if they're new).</p>`
            : ""
        }
        ${
          stats.unreadableFields
            ? `<p class="hint" style="color:var(--warn)">${plural(stats.unreadableFields, "row")} had a value that doesn't fit its field (words in a Number or Date field, say). Those values are left out; the rest of each row comes in.</p>`
            : ""
        }
        ${
          stats.fieldsNoAddress
            ? `<p class="hint">${plural(stats.fieldsNoAddress, "row")} had address fields but no address to keep them on. Those address fields are left out.</p>`
            : ""
        }
        ${
          stats.unreadableDelivery
            ? `<p class="hint" style="color:var(--warn)">${plural(stats.unreadableDelivery, "row")} had something in a Mail / Email / Both column that isn't Mail, Email, Both or None. Those are treated as if the cell were blank.</p>`
            : ""
        }
        ${
          stats.replaceCovered
            ? `<p class="hint">${plural(stats.replaceCovered, "person", "people")} ${stats.replaceCovered === 1 ? "is" : "are"} left as they are for a newsletter their organization gets as a batch.</p>`
            : ""
        }
        ${
          stats.replaceNoAddress
            ? `<p class="hint" style="color:var(--warn)">${plural(stats.replaceNoAddress, "person", "people")} ${stats.replaceNoAddress === 1 ? "doesn't" : "don't"} have the address it takes to get it that way, so ${
                stats.replaceNoAddress === 1 ? "is" : "are"
              } left as they are: ${plan.noAddressNames.map(escapeHtml).join(", ")}${stats.replaceNoAddress > plan.noAddressNames.length ? ", …" : ""}.</p>`
            : ""
        }
        ${
          stats.ambiguous
            ? `<p class="hint" style="color:var(--warn)">${plural(stats.ambiguous, "row")} could be more than one person already on the list (two John Stoltzfuses at the same address, say), so ${
                stats.ambiguous === 1 ? "it isn't" : "they aren't"
              } imported: ${plan.ambiguousNames.map(escapeHtml).join(", ")}${stats.ambiguous > plan.ambiguousNames.length ? ", …" : ""}.
              Add a middle initial in the file, or update ${stats.ambiguous === 1 ? "that person" : "them"} on the member list by hand.</p>`
            : ""
        }
        ${!options().publicationIds.length && mode() === "person" && !Object.keys(stats.starting || {}).length ? `<p class="hint">No newsletters ticked: this only adds people and updates names, addresses and fields.</p>` : ""}
        <p class="hint">A row updates someone already on the list when the Member ID matches, or else when the name matches and so does the email address or the street address
          (but never someone with a different Member ID); organizations match by name. Repeats within the file are merged too. People at the same street address, Address 2 and ZIP share one household.</p>
        ${
          matches.length
            ? `<button class="btn secondary" id="toggle-matches" type="button">Show the ${plural(stats.updated, "update")}</button>
               <div id="matches-area" style="display:none">${matchesTable(matches, stats.updated)}</div>`
            : ""
        }
      `;
      qs("#toggle-matches", area)?.addEventListener("click", (e) => {
        const box = qs("#matches-area", area);
        const open = box.style.display === "none";
        box.style.display = open ? "" : "none";
        e.target.textContent = open ? "Hide the updates" : `Show the ${plural(stats.updated, "update")}`;
      });
    }

    function matchesTable(matches, total) {
      const side = (s) =>
        `${escapeHtml(s.name || "(no name)")}${s.memberId ? ` <span class="hint">(${escapeHtml(s.memberId)})</span>` : ""}` +
        `${s.orgName ? `<br/><span class="hint">${escapeHtml(s.orgName)}</span>` : ""}` +
        `${s.email ? `<br/><span class="hint">${escapeHtml(s.email)}</span>` : ""}${s.address ? `<br/><span class="hint">${escapeHtml(s.address)}</span>` : ""}` +
        `${s.gets.length ? `<br/><span class="hint">Gets ${s.gets.map(escapeHtml).join(", ")}</span>` : ""}`;
      const label = (f) => (f.startsWith("pub:") ? f.slice(4) : IMPORT_FIELD_LABELS[f] || f);
      return `
        <table style="margin-top:12px">
          <thead><tr><th>On the list now</th><th>After the import</th><th>Changes</th></tr></thead>
          <tbody>
            ${matches.map((m) => `<tr><td>${side(m.existing)}</td><td>${side(m.incoming)}</td><td>${m.changedFields.map((f) => escapeHtml(label(f))).join(", ")}</td></tr>`).join("")}
          </tbody>
        </table>
        ${total > matches.length ? `<p class="hint">Showing the first ${matches.length.toLocaleString()} of ${total.toLocaleString()}.</p>` : ""}
      `;
    }

    async function commit() {
      if (!lastPlan) return;
      const btn = qs("#commit-import-btn", container);
      btn.disabled = true;
      btn.textContent = "Importing…";
      try {
        const stats = await window.api.commitImport(source, mapping, options());
        toast(
          mode() === "org"
            ? `Imported: ${plural(stats.orgsAdded, "new organization")}, ${stats.orgsUpdated.toLocaleString()} updated.`
            : `Imported: ${plural(stats.added, "new person", "new people")}, ${stats.updated.toLocaleString()} updated.`
        );
        window.__contactsView = { tab: mode() === "org" ? "orgs" : "people" };
        // Straight to the Duplicates page when the import brought some in.
        navigate(lastPlan.possibleDuplicates ? "duplicates" : "contacts");
      } catch (err) {
        toast(`Import failed: ${err.message}`, true);
        runPlan();
      }
    }
  },
};
