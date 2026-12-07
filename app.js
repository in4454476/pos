/* ==========================================================================
   SHOP POS - FRONTEND APPLICATION LOGIC (app.js)
   - Sidebar/Topbar date & time strictly from computer's local system clock
   - All other dates/timestamps formatted using saved settings.date_format
   - Live update when date format changes in settings.html
   - Inline editing on the same stock row + red highlight for Expired / Out of Stock
   - Out-of-stock protection on POS cart & quantity controls (including Cart + Held Bills)
   - Live inventory deduction preview on POS item buttons for Cart & Held Bills
   - Complete Sale / Complete & Print disabled until Amount Paid >= Grand Total (and > 0)
   - Category name input forced to UPPERCASE only
   - Database backup download + upload/restore support
   - Other Income shown inside Period Sales card on Reports
   - Sticker popup modal open/close support
   - Unit price on sale invoices + return invoice printing + sale discount % return calculation
   - Strict remaining quantity validation against original invoice items
   - Duplicate product check (by barcode or name) + merge into existing product
   - Inventory sections minimized on page open
   ========================================================================== */

const API_BASE = "/api";
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const UNITS_LIST = ["pcs", "kg", "g", "liter", "ml", "box", "pack", "dozen", "meter", "pair"];

let editingRowId = null;

const AppState = {
  settings: {
    shop_name: "SHOP POS",
    shop_phone: "",
    shop_email: "",
    currency_sign: "$",
    currency_pos: "before",
    date_format: "YYYY-MM-DD",
    shop_address: "",
    shop_city: "",
    shop_state: "",
    shop_zip: "",
    shop_country: "",
    receipt_printer_name: "",
    receipt_size: "80mm",
    sticker_printer_name: "",
    sticker_size: "50x25",
    sticker_price: "1",
    shop_logo: ""
  },
  categories: [],
  products: [],
  discarded: [],
  expenses: [],
  otherIncome: [],
  cart: [],
  heldBills: [],
  activeTouchCategory: "",
  lastSalePayload: null,
  lastReportData: null
};

// -------------------- API HELPER --------------------
async function apiRequest(path, options = {}) {
  const opts = {
    headers: { "Content-Type": "application/json" },
    ...options
  };
  const res = await fetch(`${API_BASE}${path}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

// -------------------- COMPUTER CLOCK (NEVER OVERRIDDEN BY SETTINGS) --------------------
function updateSidebarComputerClock() {
  const now = new Date();
  const timeEl = document.getElementById("sidebar-time");
  const dateEl = document.getElementById("sidebar-date");

  if (timeEl) {
    timeEl.textContent = now.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  }

  if (dateEl) {
    dateEl.textContent = now.toLocaleDateString([], {
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "2-digit"
    });
  }
}

// -------------------- GLOBAL DATE & CURRENCY FORMATTING --------------------
function getActiveDateFormat() {
  const sel = document.getElementById("set-date-format");
  if (sel && sel.value) {
    return sel.value;
  }
  return AppState.settings.date_format || "YYYY-MM-DD";
}

function parseDateSafe(input) {
  if (!input) return new Date();
  if (input instanceof Date) return isNaN(input.getTime()) ? new Date() : input;
  const str = String(input).trim();

  const ymdMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymdMatch) {
    return new Date(Number(ymdMatch[1]), Number(ymdMatch[2]) - 1, Number(ymdMatch[3]));
  }

  const dmySlashMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmySlashMatch) {
    return new Date(Number(dmySlashMatch[3]), Number(dmySlashMatch[2]) - 1, Number(dmySlashMatch[1]));
  }

  const dMmmYMatch = str.match(/^(\d{2})-([A-Za-z]{3})-(\d{4})$/);
  if (dMmmYMatch) {
    const mIdx = MONTHS_SHORT.findIndex((m) => m.toLowerCase() === dMmmYMatch[2].toLowerCase());
    if (mIdx >= 0) {
      return new Date(Number(dMmmYMatch[3]), mIdx, Number(dMmmYMatch[1]));
    }
  }

  const d = new Date(str);
  return isNaN(d.getTime()) ? new Date() : d;
}

function formatDateBySetting(input, fmtOverride = null) {
  if (input === null || input === undefined || String(input).trim() === "") return "-";
  const d = parseDateSafe(input);
  const fmt = fmtOverride || getActiveDateFormat();
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const mmm = MONTHS_SHORT[d.getMonth()] || "Jan";

  switch (fmt) {
    case "DD/MM/YYYY":
      return `${dd}/${mm}/${yyyy}`;
    case "MM/DD/YYYY":
      return `${mm}/${dd}/${yyyy}`;
    case "DD-MMM-YYYY":
      return `${dd}-${mmm}-${yyyy}`;
    case "YYYY-MM-DD":
    default:
      return `${yyyy}-${mm}-${dd}`;
  }
}

function formatDateTimeBySetting(input, fmtOverride = null) {
  if (input === null || input === undefined || String(input).trim() === "") return "-";
  const d = parseDateSafe(input);
  const datePart = formatDateBySetting(d, fmtOverride);
  const str = String(input).trim();
  const hasExplicitTime =
    input instanceof Date ||
    str.includes("T") ||
    str.includes(":") ||
    /\d{2}:\d{2}/.test(str);

  if (!hasExplicitTime) {
    return datePart;
  }

  const timePart = d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  return `${datePart} ${timePart}`;
}

function formatMoney(val) {
  const num = Number(val || 0);
  const formatted = num.toFixed(2);
  const sign = AppState.settings.currency_sign || "$";
  const pos = AppState.settings.currency_pos || "before";
  return pos === "after" ? `${formatted} ${sign}` : `${sign} ${formatted}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toIsoDateLocal(d = new Date()) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function getDateOnlyKey(val) {
  if (!val) return "";
  const str = String(val).trim();
  const ymd = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (ymd) return ymd[1];
  return toIsoDateLocal(parseDateSafe(str));
}

function isWithinDateRange(val, fromDate, toDate) {
  const key = getDateOnlyKey(val);
  if (!key) return true;
  if (fromDate && key < fromDate) return false;
  if (toDate && key > toDate) return false;
  return true;
}

// -------------------- RE-RENDER ALL DATE-SENSITIVE VIEWS ON FORMAT CHANGE --------------------
function refreshAllDatesAcrossUI() {
  AppState.settings.date_format = getActiveDateFormat();
  renderStock();
  renderDiscardedStock();
  renderExpensesTable();
  renderOtherIncomeTable();
  renderReportSummaryAndInvoices();
  updateDateFormatPreviewHints();
}

function updateDateFormatPreviewHints() {
  const fmt = getActiveDateFormat();
  const sampleNow = formatDateBySetting(new Date(), fmt);
  const sampleDateTime = formatDateTimeBySetting(new Date(), fmt);

  const previewEl = document.getElementById("date-format-live-preview");
  if (previewEl) {
    previewEl.textContent = `Current Date Format (${fmt}): Date = ${sampleNow} | Date & Time = ${sampleDateTime}`;
  }

  const repFromHint = document.getElementById("rep-from-formatted");
  const repToHint = document.getElementById("rep-to-formatted");
  const fromVal = document.getElementById("rep-from")?.value;
  const toVal = document.getElementById("rep-to")?.value;
  if (repFromHint) repFromHint.textContent = fromVal ? `Formatted: ${formatDateBySetting(fromVal)}` : "";
  if (repToHint) repToHint.textContent = toVal ? `Formatted: ${formatDateBySetting(toVal)}` : "";

  const stkExpHint = document.getElementById("stk-add-exp-formatted");
  const stkExpVal = document.getElementById("stk-add-exp")?.value;
  if (stkExpHint) stkExpHint.textContent = stkExpVal ? `Formatted: ${formatDateBySetting(stkExpVal)}` : "";
}

// -------------------- INITIALIZATION --------------------
document.addEventListener("DOMContentLoaded", async () => {
  updateSidebarComputerClock();
  setInterval(updateSidebarComputerClock, 1000);

  await loadSettings();
  applyPrintSizes();
  applyLogoToReceipt();

  if (document.getElementById("tab-settings")) {
    populateSettingsForm();
    const dateFmtSel = document.getElementById("set-date-format");
    if (dateFmtSel) {
      dateFmtSel.addEventListener("change", () => {
        AppState.settings.date_format = dateFmtSel.value;
        refreshAllDatesAcrossUI();
      });
    }
    const currSignEl = document.getElementById("set-currency-sign");
    const currPosEl = document.getElementById("set-currency-pos");
    if (currSignEl) {
      currSignEl.addEventListener("input", () => {
        AppState.settings.currency_sign = currSignEl.value || "$";
        refreshAllDatesAcrossUI();
      });
    }
    if (currPosEl) {
      currPosEl.addEventListener("change", () => {
        AppState.settings.currency_pos = currPosEl.value || "before";
        refreshAllDatesAcrossUI();
      });
    }
  }

  if (document.getElementById("tab-pos")) {
    await Promise.all([loadCategories(), loadProducts(), loadHeldBills()]);
    renderCategoryFilters();
    renderTouchCategories();
    renderHeldBills();
    renderSearch();
    renderCart();
  }

  if (document.getElementById("tab-inventory")) {
    setAllInventorySections(true);
    await Promise.all([loadCategories(), loadProducts(), loadDiscardedStock()]);
    renderCategoryFilters();
    renderCategories();
    populateRestockDropdown();
    updateRestockPreview();
    renderStock();
    renderDiscardedStock();
    setAllInventorySections(true);
    const stkExpInput = document.getElementById("stk-add-exp");
    if (stkExpInput) {
      stkExpInput.addEventListener("change", updateDateFormatPreviewHints);
    }
  }

  if (document.getElementById("tab-expense")) {
    await Promise.all([loadExpenses(), loadOtherIncome()]);
  }

  if (document.getElementById("tab-report")) {
    const repFrom = document.getElementById("rep-from");
    const repTo = document.getElementById("rep-to");
    if (repFrom) repFrom.addEventListener("change", updateDateFormatPreviewHints);
    if (repTo) repTo.addEventListener("change", updateDateFormatPreviewHints);
    resetReportDates();
  }

  updateDateFormatPreviewHints();
});

// -------------------- SETTINGS & BACKUP / RESTORE --------------------
async function loadSettings() {
  try {
    const s = await apiRequest("/settings");
    if (s && Object.keys(s).length) {
      AppState.settings = { ...AppState.settings, ...s };
    }
  } catch (err) {
    console.warn("Settings load error:", err.message);
  }
}

function populateSettingsForm() {
  const s = AppState.settings;
  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = v ?? "";
  };
  setVal("set-shop-name", s.shop_name);
  setVal("set-shop-phone", s.shop_phone);
  setVal("set-shop-email", s.shop_email);
  setVal("set-currency-sign", s.currency_sign || "$");
  setVal("set-currency-pos", s.currency_pos || "before");
  setVal("set-date-format", s.date_format || "YYYY-MM-DD");
  setVal("set-shop-address", s.shop_address);
  setVal("set-shop-city", s.shop_city);
  setVal("set-shop-state", s.shop_state);
  setVal("set-shop-zip", s.shop_zip);
  setVal("set-shop-country", s.shop_country);
  setVal("set-receipt-printer-name", s.receipt_printer_name);
  setVal("set-receipt-size", s.receipt_size || "80mm");
  setVal("set-sticker-printer-name", s.sticker_printer_name);
  setVal("set-sticker-size", s.sticker_size || "50x25");
  setVal("set-sticker-price", s.sticker_price ?? "1");

  updateLogoPreviewUI(s.shop_logo || "");
  updateDateFormatPreviewHints();
}

function handleShopLogoUpload(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    AppState.settings.shop_logo = reader.result;
    updateLogoPreviewUI(reader.result);
    applyLogoToReceipt();
  };
  reader.readAsDataURL(file);
}

function removeShopLogo() {
  AppState.settings.shop_logo = "";
  const input = document.getElementById("set-shop-logo");
  if (input) input.value = "";
  updateLogoPreviewUI("");
  applyLogoToReceipt();
}

function updateLogoPreviewUI(dataUrl) {
  const preview = document.getElementById("set-logo-preview");
  const btnRemove = document.getElementById("btn-remove-logo");
  if (preview) {
    if (dataUrl) {
      preview.src = dataUrl;
      preview.style.display = "block";
    } else {
      preview.src = "";
      preview.style.display = "none";
    }
  }
  if (btnRemove) {
    btnRemove.style.display = dataUrl ? "inline-flex" : "none";
  }
}

function applyLogoToReceipt() {
  const rLogo = document.getElementById("r-logo");
  if (!rLogo) return;
  if (AppState.settings.shop_logo) {
    rLogo.src = AppState.settings.shop_logo;
    rLogo.style.display = "block";
  } else {
    rLogo.src = "";
    rLogo.style.display = "none";
  }
}

function applyPrintSizes() {
  const sizeSelect = document.getElementById("set-receipt-size");
  const rSize = sizeSelect ? sizeSelect.value : AppState.settings.receipt_size || "80mm";
  let styleTag = document.getElementById("dynamic-print-style");
  if (!styleTag) {
    styleTag = document.createElement("style");
    styleTag.id = "dynamic-print-style";
    document.head.appendChild(styleTag);
  }
  const maxWidth = rSize === "A4" ? "210mm" : rSize;
  styleTag.textContent = `@media print { .receipt { max-width: ${maxWidth} !important; } }`;
}

async function savePrintSettings(event) {
  event.preventDefault();
  const payload = {
    shop_name: document.getElementById("set-shop-name")?.value.trim() || "SHOP POS",
    shop_phone: document.getElementById("set-shop-phone")?.value.trim() || "",
    shop_email: document.getElementById("set-shop-email")?.value.trim() || "",
    currency_sign: document.getElementById("set-currency-sign")?.value.trim() || "$",
    currency_pos: document.getElementById("set-currency-pos")?.value || "before",
    date_format: document.getElementById("set-date-format")?.value || "YYYY-MM-DD",
    shop_address: document.getElementById("set-shop-address")?.value.trim() || "",
    shop_city: document.getElementById("set-shop-city")?.value.trim() || "",
    shop_state: document.getElementById("set-shop-state")?.value.trim() || "",
    shop_zip: document.getElementById("set-shop-zip")?.value.trim() || "",
    shop_country: document.getElementById("set-shop-country")?.value.trim() || "",
    receipt_printer_name: document.getElementById("set-receipt-printer-name")?.value.trim() || "",
    receipt_size: document.getElementById("set-receipt-size")?.value || "80mm",
    sticker_printer_name: document.getElementById("set-sticker-printer-name")?.value.trim() || "",
    sticker_size: document.getElementById("set-sticker-size")?.value || "50x25",
    sticker_price: document.getElementById("set-sticker-price")?.value ?? "1",
    shop_logo: AppState.settings.shop_logo || ""
  };

  try {
    const res = await apiRequest("/settings", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    AppState.settings = { ...AppState.settings, ...(res.settings || payload) };
    applyPrintSizes();
    applyLogoToReceipt();
    refreshAllDatesAcrossUI();
    alert("Settings saved! Date format updated across pages (clock stays on computer time).");
  } catch (err) {
    alert(err.message);
  }
}

function downloadDatabaseBackup() {
  window.location.href = `${API_BASE}/backup`;
}

function triggerRestoreBackup() {
  const input = document.getElementById("restore-backup-file");
  if (!input) return;
  input.value = "";
  input.click();
}

async function handleRestoreBackupFile(event) {
  const file = event.target?.files?.[0];
  if (!file) return;

  const ok = confirm(
    `Restore backup from "${file.name}"?\n\nThis will overwrite current POS data with the uploaded backup.`
  );
  if (!ok) {
    event.target.value = "";
    return;
  }

  try {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("backup", file);

    let res = await fetch(`${API_BASE}/backup/restore`, {
      method: "POST",
      body: formData
    });

    if (res.status === 404) {
      res = await fetch(`${API_BASE}/restore`, {
        method: "POST",
        body: formData
      });
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || data.message || `Restore failed (${res.status})`);
    }

    await loadSettings();
    populateSettingsForm();
    applyPrintSizes();
    applyLogoToReceipt();
    refreshAllDatesAcrossUI();
    alert("Backup restored successfully!");
  } catch (err) {
    alert(`Restore error: ${err.message}`);
  } finally {
    event.target.value = "";
  }
}

// -------------------- CATEGORIES --------------------
function forceCategoryUppercase(inputEl) {
  if (!inputEl) return;
  const start = inputEl.selectionStart;
  const end = inputEl.selectionEnd;
  const upperVal = inputEl.value.toUpperCase();
  if (inputEl.value !== upperVal) {
    inputEl.value = upperVal;
    if (typeof start === "number" && typeof end === "number") {
      inputEl.setSelectionRange(start, end);
    }
  }
}

async function loadCategories() {
  AppState.categories = await apiRequest("/categories");
}

function renderCategoryFilters() {
  const selects = [
    document.getElementById("pos-cat-filter"),
    document.getElementById("stock-cat-filter"),
    document.getElementById("p-category")
  ];
  selects.forEach((sel) => {
    if (!sel) return;
    const prev = sel.value;
    const isProductForm = sel.id === "p-category";
    sel.innerHTML = isProductForm
      ? `<option value="">-- Category --</option>`
      : `<option value="">All Categories</option>`;

    AppState.categories.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = String(c.id);
      opt.textContent = c.name;
      sel.appendChild(opt);
    });
    if (prev) sel.value = prev;
  });
}

function renderCategories() {
  const tbody = document.getElementById("cat-body");
  if (!tbody) return;
  const q = (document.getElementById("cat-filter")?.value || "").trim().toLowerCase();
  const list = AppState.categories.filter((c) =>
    !q || c.name.toLowerCase().includes(q) || (c.description || "").toLowerCase().includes(q)
  );

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="center">No categories found.</td></tr>`;
    return;
  }

  tbody.innerHTML = list
    .map((c) => `
      <tr>
        <td><strong>${escapeHtml(c.name)}</strong></td>
        <td>${escapeHtml(c.description || "-")}</td>
        <td>${Number(c.item_count || 0)}</td>
        <td>
          <div class="row-gap">
            <button type="button" class="btn sm" onclick="editCategory(${c.id})">Edit</button>
            <button type="button" class="btn sm danger" onclick="deleteCategory(${c.id})">Delete</button>
          </div>
        </td>
      </tr>
    `)
    .join("");
}

function editCategory(id) {
  const cat = AppState.categories.find((c) => c.id === id);
  if (!cat) return;
  document.getElementById("cat-id").value = cat.id;
  document.getElementById("cat-name").value = (cat.name || "").toUpperCase();
}

function resetCategoryForm() {
  document.getElementById("cat-id").value = "";
  document.getElementById("cat-name").value = "";
}

async function saveCategory(event) {
  event.preventDefault();
  const id = document.getElementById("cat-id")?.value;
  const name = (document.getElementById("cat-name")?.value || "").trim().toUpperCase();
  if (!name) return;

  try {
    if (id) {
      await apiRequest(`/categories/${id}`, {
        method: "PUT",
        body: JSON.stringify({ name })
      });
    } else {
      await apiRequest("/categories", {
        method: "POST",
        body: JSON.stringify({ name })
      });
    }
    resetCategoryForm();
    await loadCategories();
    renderCategoryFilters();
    renderCategories();
    renderTouchCategories();
  } catch (err) {
    alert(err.message);
  }
}

async function deleteCategory(id) {
  if (!confirm("Delete this category?")) return;
  try {
    await apiRequest(`/categories/${id}`, { method: "DELETE" });
    await Promise.all([loadCategories(), loadProducts()]);
    renderCategoryFilters();
    renderCategories();
    renderStock();
    renderTouchCategories();
  } catch (err) {
    alert(err.message);
  }
}

// -------------------- PRODUCTS, DUPLICATE CHECK & MERGE, RESTOCK & DISCARD --------------------
async function loadProducts() {
  AppState.products = await apiRequest("/products");
}

function findDuplicateProduct(barcode, name, excludeId = null) {
  const normBarcode = String(barcode || "").trim().toLowerCase();
  const normName = String(name || "").trim().toLowerCase();

  return (
    AppState.products.find((p) => {
      if (excludeId !== null && excludeId !== "" && Number(p.id) === Number(excludeId)) {
        return false;
      }
      const pBarcode = String(p.barcode || "").trim().toLowerCase();
      const pName = String(p.name || "").trim().toLowerCase();
      const barcodeMatch = normBarcode !== "" && pBarcode !== "" && pBarcode === normBarcode;
      const nameMatch = normName !== "" && pName === normName;
      return barcodeMatch || nameMatch;
    }) || null
  );
}

function resetProdForm() {
  document.getElementById("p-id").value = "";
  document.getElementById("p-exp").value = "";
  document.getElementById("p-barcode").value = "";
  document.getElementById("p-category").value = "";
  document.getElementById("p-unit").value = "pcs";
  document.getElementById("p-name").value = "";
  document.getElementById("p-buy").value = "";
  document.getElementById("p-sell").value = "";
}

function editProduct(id) {
  const p = AppState.products.find((x) => Number(x.id) === Number(id));
  if (!p) return;
  editingRowId = Number(id);
  renderStock();
}

function cancelInlineEdit() {
  editingRowId = null;
  renderStock();
}

async function saveInlineProduct(id) {
  const p = AppState.products.find((x) => Number(x.id) === Number(id));
  if (!p) return;

  const barcodeEl = document.getElementById(`edit-barcode-${id}`);
  const catEl = document.getElementById(`edit-cat-${id}`);
  const nameEl = document.getElementById(`edit-name-${id}`);
  const unitEl = document.getElementById(`edit-unit-${id}`);
  const buyEl = document.getElementById(`edit-buy-${id}`);
  const sellEl = document.getElementById(`edit-sell-${id}`);
  const expEl = document.getElementById(`edit-exp-${id}`);

  const payload = {
    barcode: barcodeEl ? barcodeEl.value.trim() : p.barcode || "",
    category_id: catEl && catEl.value !== "" ? catEl.value : null,
    name: nameEl ? nameEl.value.trim() : p.name || "",
    unit: unitEl ? unitEl.value.trim() || "pcs" : p.unit || "pcs",
    buy_price: buyEl ? Number(buyEl.value || 0) : Number(p.buy_price || 0),
    sell_price: sellEl ? Number(sellEl.value || 0) : Number(p.sell_price || 0),
    expiry_date: expEl ? expEl.value.trim() : p.expiry_date || ""
  };

  if (!payload.name) {
    alert("Product name is required.");
    nameEl?.focus();
    return;
  }

  const dup = findDuplicateProduct(payload.barcode, payload.name, id);
  if (dup) {
    alert(
      `Duplicate entry blocked! Another product already exists with the same barcode or name: "${dup.name}" (${dup.barcode}).`
    );
    return;
  }

  try {
    await apiRequest(`/products/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload)
    });
    editingRowId = null;
    await loadProducts();
    populateRestockDropdown();
    updateRestockPreview();
    renderStock();
    renderSearch();
  } catch (err) {
    alert(err.message);
  }
}

async function saveProduct(event) {
  event.preventDefault();
  const id = document.getElementById("p-id")?.value;
  const payload = {
    barcode: document.getElementById("p-barcode")?.value.trim() || "",
    category_id: document.getElementById("p-category")?.value || null,
    unit: document.getElementById("p-unit")?.value || "pcs",
    name: document.getElementById("p-name")?.value.trim() || "",
    buy_price: Number(document.getElementById("p-buy")?.value || 0),
    sell_price: Number(document.getElementById("p-sell")?.value || 0),
    expiry_date: document.getElementById("p-exp")?.value || ""
  };

  if (!payload.name) {
    alert("Product name is required.");
    return;
  }

  const dup = findDuplicateProduct(payload.barcode, payload.name, id || null);
  if (dup) {
    if (!id) {
      alert(
        `Duplicate entry not allowed! "${dup.name}" (Barcode: ${dup.barcode}) already exists. Merging into existing product...`
      );
      try {
        await apiRequest(`/products/${dup.id}`, {
          method: "PUT",
          body: JSON.stringify({
            barcode: dup.barcode,
            category_id: payload.category_id ?? dup.category_id ?? null,
            unit: payload.unit || dup.unit || "pcs",
            name: dup.name,
            buy_price: payload.buy_price > 0 ? payload.buy_price : Number(dup.buy_price || 0),
            sell_price: payload.sell_price > 0 ? payload.sell_price : Number(dup.sell_price || 0),
            expiry_date: payload.expiry_date || dup.expiry_date || ""
          })
        });
        resetProdForm();
        await loadProducts();
        populateRestockDropdown();
        updateRestockPreview();
        renderStock();
        renderSearch();
        alert(`Merged into existing product "${dup.name}" (${dup.barcode}).`);
      } catch (err) {
        alert(err.message);
      }
      return;
    } else {
      alert(
        `Duplicate entry not allowed! Another product "${dup.name}" (${dup.barcode}) already uses this barcode or name.`
      );
      return;
    }
  }

  try {
    if (id) {
      await apiRequest(`/products/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    } else {
      await apiRequest("/products", { method: "POST", body: JSON.stringify(payload) });
    }
    resetProdForm();
    await loadProducts();
    populateRestockDropdown();
    renderStock();
    renderSearch();
  } catch (err) {
    alert(err.message);
  }
}

async function deleteProduct(id) {
  if (!confirm("Delete this product?")) return;
  try {
    await apiRequest(`/products/${id}`, { method: "DELETE" });
    if (Number(editingRowId) === Number(id)) editingRowId = null;
    await loadProducts();
    populateRestockDropdown();
    renderStock();
    renderSearch();
  } catch (err) {
    alert(err.message);
  }
}

function populateRestockDropdown(filteredList = null) {
  const sel = document.getElementById("stk-add-prod");
  if (!sel) return;
  const prev = sel.value;
  const list = filteredList || AppState.products;
  sel.innerHTML = `<option value="">-- Select Product --</option>`;
  list.forEach((p) => {
    const opt = document.createElement("option");
    opt.value = String(p.id);
    opt.textContent = `${p.name} (${p.barcode}) [Stock: ${Number(p.stock || 0)}]`;
    sel.appendChild(opt);
  });
  if (prev && list.some((p) => String(p.id) === prev)) {
    sel.value = prev;
  }
}

function filterRestockProducts() {
  const q = (document.getElementById("stk-add-search")?.value || "").trim().toLowerCase();
  const matches = AppState.products.filter((p) =>
    !q || p.name.toLowerCase().includes(q) || (p.barcode || "").toLowerCase().includes(q)
  );
  populateRestockDropdown(matches);
  if (matches.length === 1) {
    document.getElementById("stk-add-prod").value = String(matches[0].id);
    syncStockDefaults();
  }
}

function syncStockDefaults() {
  const prodId = Number(document.getElementById("stk-add-prod")?.value || 0);
  const p = AppState.products.find((x) => x.id === prodId);
  if (p) {
    document.getElementById("stk-add-cost").value = Number(p.buy_price || 0);
    document.getElementById("stk-add-sell").value = Number(p.sell_price || 0);
    document.getElementById("stk-add-exp").value = p.expiry_date || "";
  }
  updateRestockPreview();
  updateDateFormatPreviewHints();
}

function updateRestockPreview() {
  const prevEl = document.getElementById("stk-prev-info");
  const finalEl = document.getElementById("stk-final-qty");
  const avgEl = document.getElementById("stk-new-avg-cost");
  if (!prevEl || !finalEl || !avgEl) return;

  const prodId = Number(document.getElementById("stk-add-prod")?.value || 0);
  const p = AppState.products.find((x) => x.id === prodId);
  const addQty = Math.max(0, Number(document.getElementById("stk-add-qty")?.value || 0));

  if (!p) {
    prevEl.textContent = `0.00 @ ${formatMoney(0)}`;
    finalEl.textContent = "0.00";
    avgEl.textContent = formatMoney(0);
    return;
  }

  const oldQty = Math.max(0, Number(p.stock || 0));
  const oldCost = Number(p.buy_price || 0);
  const costInput = document.getElementById("stk-add-cost")?.value;
  const newCost = costInput !== "" && costInput !== undefined ? Number(costInput) : oldCost;

  const finalQty = oldQty + addQty;
  const newAvg = finalQty > 0 ? ((oldQty * oldCost) + (addQty * newCost)) / finalQty : newCost;

  prevEl.textContent = `${oldQty.toFixed(2)} @ ${formatMoney(oldCost)}`;
  finalEl.textContent = finalQty.toFixed(2);
  avgEl.textContent = formatMoney(newAvg);
}

async function addInventoryStock(event) {
  event.preventDefault();
  const prodId = Number(document.getElementById("stk-add-prod")?.value || 0);
  const qty = Number(document.getElementById("stk-add-qty")?.value || 0);
  if (!prodId || qty <= 0) {
    alert("Select a product and enter a valid quantity.");
    return;
  }

  const payload = {
    qty,
    unit_cost: document.getElementById("stk-add-cost")?.value,
    sell_price: document.getElementById("stk-add-sell")?.value,
    expiry_date: document.getElementById("stk-add-exp")?.value || "",
    note: document.getElementById("stk-add-note")?.value.trim() || "",
    record_expense: true
  };

  try {
    await apiRequest(`/products/${prodId}/restock`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    document.getElementById("stk-add-qty").value = "";
    document.getElementById("stk-add-note").value = "";
    await loadProducts();
    populateRestockDropdown();
    renderStock();
    updateRestockPreview();
    updateDateFormatPreviewHints();
    alert("Stock added and expense recorded.");
  } catch (err) {
    alert(err.message);
  }
}

function renderStock() {
  const tbody = document.getElementById("stock-body");
  if (!tbody) return;

  const catFilter = document.getElementById("stock-cat-filter")?.value || "";
  const q = (document.getElementById("stock-filter")?.value || "").trim().toLowerCase();
  const todayStr = toIsoDateLocal();

  const list = AppState.products.filter((p) => {
    const matchCat = !catFilter || String(p.category_id || "") === catFilter;
    const matchQ =
      !q ||
      p.name.toLowerCase().includes(q) ||
      (p.barcode || "").toLowerCase().includes(q) ||
      (p.category_name || "").toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  let totalPurchaseValue = 0;

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="center">No products in stock.</td></tr>`;
    const totEl = document.getElementById("total-stock-purchase-price");
    if (totEl) totEl.textContent = formatMoney(0);
    return;
  }

  tbody.innerHTML = list
    .map((p) => {
      const stockQty = Number(p.stock || 0);
      const buyVal = Number(p.buy_price || 0);
      totalPurchaseValue += Math.max(0, stockQty) * buyVal;

      const isOutOfStock = stockQty <= 0;
      const isExpired = Boolean(p.expiry_date && p.expiry_date < todayStr);
      const isRedRow = isOutOfStock || isExpired;

      let status = "In Stock";
      if (isOutOfStock) status = "Out of Stock";
      else if (isExpired) status = "Expired";
      else if (stockQty <= 5) status = "Low Stock";

      const rowClass = isRedRow ? "row-alert-red" : "";

      if (editingRowId !== null && Number(p.id) === Number(editingRowId)) {
        const catOptions =
          `<option value="">-- None --</option>` +
          AppState.categories
            .map(
              (c) =>
                `<option value="${c.id}" ${String(p.category_id || "") === String(c.id) ? "selected" : ""}>${escapeHtml(c.name)}</option>`
            )
            .join("");

        const unitOptions = UNITS_LIST
          .map(
            (u) =>
              `<option value="${u}" ${(p.unit || "pcs") === u ? "selected" : ""}>${u}</option>`
          )
          .join("");

        return `
          <tr class="${rowClass}">
            <td><input type="text" id="edit-barcode-${p.id}" class="inline-edit-input" value="${escapeHtml(p.barcode || "")}"></td>
            <td><select id="edit-cat-${p.id}" class="inline-edit-select">${catOptions}</select></td>
            <td><input type="text" id="edit-name-${p.id}" class="inline-edit-input" value="${escapeHtml(p.name || "")}" required></td>
            <td><select id="edit-unit-${p.id}" class="inline-edit-select">${unitOptions}</select></td>
            <td><input type="number" id="edit-buy-${p.id}" class="inline-edit-input" step="0.01" min="0" value="${buyVal}"></td>
            <td><input type="number" id="edit-sell-${p.id}" class="inline-edit-input" step="0.01" min="0" value="${Number(p.sell_price || 0)}"></td>
            <td>${stockQty}</td>
            <td><input type="date" id="edit-exp-${p.id}" class="inline-edit-input" value="${escapeHtml(p.expiry_date || "")}"></td>
            <td><strong>${status}</strong></td>
            <td>
              <div class="row-gap">
                <button type="button" class="btn sm primary" onclick="saveInlineProduct(${p.id})">Save</button>
                <button type="button" class="btn sm" onclick="cancelInlineEdit()">Cancel</button>
              </div>
            </td>
          </tr>
        `;
      }

      const expFormatted = p.expiry_date ? formatDateBySetting(p.expiry_date) : "-";

      return `
        <tr class="${rowClass}">
          <td>${escapeHtml(p.barcode)}</td>
          <td>${escapeHtml(p.category_name || "-")}</td>
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td>${escapeHtml(p.unit || "pcs")}</td>
          <td>${formatMoney(buyVal)}</td>
          <td>${formatMoney(p.sell_price)}</td>
          <td>${stockQty}</td>
          <td><strong>${escapeHtml(expFormatted)}</strong></td>
          <td><strong>${status}</strong></td>
          <td>
            <div class="row-gap">
              <button type="button" class="btn sm" onclick="editProduct(${p.id})">Edit</button>
              <button type="button" class="btn sm warn" onclick="openStickerBox(${p.id})">Sticker</button>
              <button type="button" class="btn sm danger" onclick="discardStockPrompt(${p.id})">Discard</button>
              <button type="button" class="btn sm danger" onclick="deleteProduct(${p.id})">Del</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  const totEl = document.getElementById("total-stock-purchase-price");
  if (totEl) totEl.textContent = formatMoney(totalPurchaseValue);
}

async function discardStockPrompt(prodId) {
  const p = AppState.products.find((x) => x.id === prodId);
  if (!p) return;
  const qtyStr = prompt(`Discard quantity for "${p.name}" (Available: ${p.stock}):`, "1");
  if (!qtyStr) return;
  const qty = Number(qtyStr);
  if (isNaN(qty) || qty <= 0) {
    alert("Invalid quantity.");
    return;
  }
  const reason = prompt("Reason (Expired / Damaged / Loss):", "Expired") || "Expired";

  try {
    await apiRequest(`/products/${prodId}/discard`, {
      method: "POST",
      body: JSON.stringify({ qty, reason })
    });
    await Promise.all([loadProducts(), loadDiscardedStock()]);
    populateRestockDropdown();
    renderStock();
    renderDiscardedStock();
  } catch (err) {
    alert(err.message);
  }
}

async function loadDiscardedStock() {
  AppState.discarded = await apiRequest("/discarded-stock");
}

function renderDiscardedStock() {
  const tbody = document.getElementById("discard-body");
  if (!tbody) return;
  const list = AppState.discarded || [];
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="center">No discarded stock records.</td></tr>`;
    return;
  }
  tbody.innerHTML = list
    .map((d) => `
      <tr>
        <td>${escapeHtml(formatDateTimeBySetting(d.created_at || d.entry_date))}</td>
        <td>${escapeHtml(d.product_name)}</td>
        <td>${Number(d.qty)}</td>
        <td>${escapeHtml(d.reason || "-")}</td>
      </tr>
    `)
    .join("");
}

function toggleSectionMinimize(secId, btn) {
  const sec = document.getElementById(secId);
  if (!sec) return;
  sec.classList.toggle("minimized");
  if (btn) {
    btn.textContent = sec.classList.contains("minimized") ? "Maximize" : "Minimize";
  }
}

function setAllInventorySections(minimize) {
  const ids = ["sec-categories", "sec-add-product", "sec-add-stock", "sec-current-stock", "sec-discarded-stock"];
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle("minimized", minimize);
    const btn = el.querySelector(".sec-toggle-btn");
    if (btn) btn.textContent = minimize ? "Maximize" : "Minimize";
  });
}

function printInventoryStock() {
  const receipt = document.getElementById("receipt");
  if (!receipt) {
    window.print();
    return;
  }

  applyLogoToReceipt();
  applyPrintSizes();

  const catFilter = document.getElementById("stock-cat-filter")?.value || "";
  const q = (document.getElementById("stock-filter")?.value || "").trim().toLowerCase();

  const filteredProducts = (AppState.products || []).filter((p) => {
    const matchCat = !catFilter || String(p.category_id || "") === catFilter;
    const matchQ =
      !q ||
      String(p.name || "").toLowerCase().includes(q) ||
      String(p.barcode || "").toLowerCase().includes(q) ||
      String(p.category_name || "").toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  const groupedMap = new Map();
  filteredProducts.forEach((p) => {
    const catLabel = String(p.category_name || "").trim().toUpperCase() || "UNCATEGORIZED";
    if (!groupedMap.has(catLabel)) {
      groupedMap.set(catLabel, []);
    }
    groupedMap.get(catLabel).push(p);
  });

  const sortedCategories = Array.from(groupedMap.keys()).sort((a, b) => {
    if (a === "UNCATEGORIZED") return 1;
    if (b === "UNCATEGORIZED") return -1;
    return a.localeCompare(b);
  });

  document.getElementById("r-shop").textContent = `${AppState.settings.shop_name} - CATEGORY-WISE STOCK`;
  document.getElementById("r-contact").textContent = AppState.settings.shop_phone || "";
  document.getElementById("r-address").textContent = "";
  document.getElementById("r-meta").innerHTML = `
    <div>Date: ${escapeHtml(formatDateBySetting(new Date()))}</div>
    <div>Categories: <strong>${sortedCategories.length}</strong> | Items: <strong>${filteredProducts.length}</strong></div>
  `;

  if (!sortedCategories.length) {
    document.getElementById("r-items").innerHTML = `<div style="text-align:center;padding:6px;">No stock items to print.</div>`;
    document.getElementById("r-totals").innerHTML = "";
    window.print();
    return;
  }

  let totalStockQty = 0;

  const itemsHtml = sortedCategories
    .map((catName) => {
      const catItems = groupedMap.get(catName) || [];
      let catQtySum = 0;

      const rowsHtml = catItems
        .map((p) => {
          const qty = Number(p.stock || 0);
          catQtySum += Math.max(0, qty);
          totalStockQty += Math.max(0, qty);

          const expStr = p.expiry_date ? ` | Exp: ${formatDateBySetting(p.expiry_date)}` : "";
          return `
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;padding:2px 0;border-bottom:1px dotted #ccc;">
              <div>
                <div><strong>${escapeHtml(p.name)}</strong></div>
                ${expStr ? `<div style="font-size:0.8em;">${escapeHtml(expStr.replace(/^ \| /, ""))}</div>` : ""}
              </div>
              <div style="text-align:right;white-space:nowrap;">
                <strong>${qty}</strong> ${escapeHtml(p.unit || "pcs")}
              </div>
            </div>
          `;
        })
        .join("");

      return `
        <div style="margin-bottom:8px;border:1px solid #000;padding:4px;">
          <div style="font-weight:900;font-size:0.95em;background:#f0f0f0;padding:2px 4px;margin-bottom:3px;border-bottom:1px solid #000;">
            CATEGORY: ${escapeHtml(catName)} (${catItems.length})
          </div>
          ${rowsHtml}
          <div style="display:flex;justify-content:space-between;font-size:0.82em;font-weight:700;margin-top:3px;padding-top:2px;">
            <span>Category Total Qty:</span>
            <span>${catQtySum}</span>
          </div>
        </div>
      `;
    })
    .join("");

  document.getElementById("r-items").innerHTML = itemsHtml;
  document.getElementById("r-totals").innerHTML = `
    <div style="display:flex;justify-content:space-between;font-weight:bold;">
      <span>Total Stock Qty:</span>
      <span>${totalStockQty}</span>
    </div>
  `;

  window.print();
}
// -------------------- BARCODE STICKERS POPUP --------------------
function openStickerBox(prodId) {
  const p = AppState.products.find((x) => Number(x.id) === Number(prodId));
  if (!p) return;
  document.getElementById("stk-prod-id").value = p.id;
  document.getElementById("stk-prod-name").value = p.name;
  document.getElementById("stk-code-view").value = p.barcode;
  document.getElementById("stk-qty").value = "1";
  document.getElementById("stk-size-modal").value = AppState.settings.sticker_size || "50x25";
  document.getElementById("stk-price-modal").value = AppState.settings.sticker_price ?? "1";

  const modal = document.getElementById("sticker-modal");
  if (modal) {
    modal.classList.remove("hidden");
    modal.classList.remove("minimized");
  }
}

function closeStickerBox() {
  const modal = document.getElementById("sticker-modal");
  if (modal) {
    modal.classList.add("hidden");
  }
}

function printBarcodeStickers() {
  const code = document.getElementById("stk-code-view")?.value || "";
  const name = document.getElementById("stk-prod-name")?.value || "";
  const qty = Math.max(1, Math.min(500, Number(document.getElementById("stk-qty")?.value || 1)));
  const size = document.getElementById("stk-size-modal")?.value || "50x25";
  const showPrice = document.getElementById("stk-price-modal")?.value === "1";
  const prodId = Number(document.getElementById("stk-prod-id")?.value || 0);
  const prod = AppState.products.find((x) => x.id === prodId);

  const sheet = document.getElementById("sticker-sheet");
  if (!sheet || !code) return;

  const dims =
    size === "38x25"
      ? "width:38mm;height:25mm;"
      : size === "A4"
      ? "width:50mm;height:25mm;display:inline-block;margin:2mm;"
      : "width:50mm;height:25mm;";

  sheet.innerHTML = Array.from({ length: qty }, (_, idx) => `
    <div style="${dims}padding:2mm;text-align:center;page-break-inside:avoid;">
      <div style="font-size:9px;font-weight:700;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;">${escapeHtml(name)}</div>
      <svg id="bc-${idx}"></svg>
      ${showPrice && prod ? `<div style="font-size:10px;font-weight:800;">${escapeHtml(formatMoney(prod.sell_price))}</div>` : ""}
    </div>
  `).join("");

  if (typeof JsBarcode === "function") {
    for (let i = 0; i < qty; i++) {
      try {
        JsBarcode(`#bc-${i}`, code, {
          format: "CODE128",
          width: 1.4,
          height: 28,
          displayValue: true,
          fontSize: 9,
          margin: 1
        });
      } catch (_) {}
    }
  }

  const cleanupStickerPrint = () => {
    document.body.classList.remove("printing-stickers");
    window.removeEventListener("afterprint", cleanupStickerPrint);
  };

  window.addEventListener("afterprint", cleanupStickerPrint);
  document.body.classList.add("printing-stickers");
  window.print();
  setTimeout(cleanupStickerPrint, 1000);
}

// -------------------- POS STOCK RESERVATION HELPERS (CART + HELD BILLS) --------------------
function getHeldReservedQty(prodId) {
  let heldQty = 0;
  for (const bill of AppState.heldBills || []) {
    if (!bill || !bill.cart_json) continue;
    try {
      const items = JSON.parse(bill.cart_json);
      if (!Array.isArray(items)) continue;
      for (const it of items) {
        if (Number(it.product_id ?? it.id) === Number(prodId)) {
          heldQty += Number(it.qty || 0);
        }
      }
    } catch (_) {}
  }
  return Number(heldQty.toFixed(2));
}

function getCartReservedQty(prodId) {
  let cartQty = 0;
  for (const it of AppState.cart || []) {
    if (Number(it.product_id ?? it.id) === Number(prodId)) {
      cartQty += Number(it.qty || 0);
    }
  }
  return Number(cartQty.toFixed(2));
}

function getDisplayAvailableStock(prodId) {
  const p = AppState.products.find((x) => Number(x.id) === Number(prodId));
  if (!p) return 0;
  const baseStock = Number(p.stock || 0);
  const reserved = getCartReservedQty(prodId) + getHeldReservedQty(prodId);
  return Math.max(0, Number((baseStock - reserved).toFixed(2)));
}

// -------------------- POS COUNTER, CATEGORIES, CART & HELD BILLS --------------------
function renderTouchCategories() {
  const bar = document.getElementById("touch-category-bar");
  if (!bar) return;

  let html = `<button type="button" class="touch-cat-btn ${AppState.activeTouchCategory === "" ? "active" : ""}" data-cat="" onclick="selectTouchCategory('', this)">All Items</button>`;
  AppState.categories.forEach((c) => {
    const active = String(c.id) === AppState.activeTouchCategory ? "active" : "";
    html += `<button type="button" class="touch-cat-btn ${active}" data-cat="${c.id}" onclick="selectTouchCategory('${c.id}', this)">${escapeHtml(c.name)}</button>`;
  });
  bar.innerHTML = html;
}

function selectTouchCategory(catId, btnEl) {
  AppState.activeTouchCategory = String(catId || "");
  const sel = document.getElementById("pos-cat-filter");
  if (sel) sel.value = AppState.activeTouchCategory;

  document.querySelectorAll(".touch-cat-btn").forEach((b) => b.classList.remove("active"));
  if (btnEl) {
    btnEl.classList.add("active");
  } else {
    document.querySelector(`.touch-cat-btn[data-cat="${AppState.activeTouchCategory}"]`)?.classList.add("active");
  }
  renderSearch();
}

function syncTouchCategoryFromSelect() {
  const val = document.getElementById("pos-cat-filter")?.value || "";
  selectTouchCategory(val, null);
}

function renderSearch() {
  const box = document.getElementById("search-results");
  if (!box) return;

  const q = (document.getElementById("pos-search")?.value || "").trim().toLowerCase();
  const cat = AppState.activeTouchCategory || document.getElementById("pos-cat-filter")?.value || "";

  if (q.length >= 4) {
    const exactBarcode = AppState.products.find((p) => (p.barcode || "").toLowerCase() === q);
    if (exactBarcode) {
      document.getElementById("pos-search").value = "";
      if (getDisplayAvailableStock(exactBarcode.id) <= 0) {
        alert(`"${exactBarcode.name}" is Out of Stock and cannot be added to the cart.`);
        return;
      }
      addToCart(exactBarcode.id);
      return;
    }
  }

  const matches = AppState.products.filter((p) => {
    const matchCat = !cat || String(p.category_id || "") === cat;
    const matchQ =
      !q ||
      p.name.toLowerCase().includes(q) ||
      (p.barcode || "").toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  if (!matches.length) {
    box.innerHTML = `<div class="center" style="grid-column:1/-1;padding:12px;">No matching items</div>`;
    return;
  }

  box.innerHTML = matches
    .slice(0, 40)
    .map((p) => {
      const availQty = getDisplayAvailableStock(p.id);
      const isOut = availQty <= 0;
      const btnClass = isOut ? "btn pos-item-square-btn out-of-stock-btn" : "btn pos-item-square-btn";
      const stockLabel = isOut ? "Out (0)" : `Stk: ${availQty} ${escapeHtml(p.unit || "")}`;

      return `
        <button type="button" class="${btnClass}" onclick="addToCart(${p.id})">
          <span class="pos-item-title">${escapeHtml(p.name)}</span>
          <span class="pos-item-price">${escapeHtml(formatMoney(p.sell_price))}</span>
          <span class="pos-item-stock">${stockLabel}</span>
        </button>
      `;
    })
    .join("");
}

function addToCart(prodId) {
  const p = AppState.products.find((x) => Number(x.id) === Number(prodId));
  if (!p) return;

  const availNow = getDisplayAvailableStock(p.id);
  if (availNow <= 0) {
    alert(`"${p.name}" is Out of Stock and cannot be added to the cart.`);
    return;
  }

  const existing = AppState.cart.find((item) => Number(item.product_id) === Number(p.id));
  if (existing) {
    existing.qty = Number((existing.qty + 1).toFixed(2));
  } else {
    AppState.cart.push({
      product_id: p.id,
      name: p.name,
      barcode: p.barcode,
      unit: p.unit || "pcs",
      sell_price: Number(p.sell_price || 0),
      qty: 1
    });
  }
  renderCart();
  renderSearch();
}

function updateCartQty(idx, deltaOrVal, isDirect = false) {
  const item = AppState.cart[idx];
  if (!item) return;

  const prod = AppState.products.find((x) => Number(x.id) === Number(item.product_id));
  const baseStock = prod ? Number(prod.stock || 0) : Infinity;
  const heldQty = prod ? getHeldReservedQty(prod.id) : 0;
  const maxAllowedForItem = isFinite(baseStock) ? Math.max(0, Number((baseStock - heldQty).toFixed(2))) : Infinity;

  let nextQty = isDirect ? Number(deltaOrVal) : Number((item.qty + deltaOrVal).toFixed(2));
  if (isNaN(nextQty) || nextQty <= 0) {
    AppState.cart.splice(idx, 1);
    renderCart();
    renderSearch();
    return;
  }

  if (maxAllowedForItem <= 0) {
    AppState.cart.splice(idx, 1);
    alert(`"${item.name}" is Out of Stock and has been removed from the cart.`);
    renderCart();
    renderSearch();
    return;
  }

  if (nextQty > maxAllowedForItem) {
    alert(`Only ${maxAllowedForItem} stock available for "${item.name}".`);
    nextQty = maxAllowedForItem;
  }

  item.qty = nextQty;
  renderCart();
  renderSearch();
}

function removeCartItem(idx) {
  AppState.cart.splice(idx, 1);
  renderCart();
  renderSearch();
}

function clearCart() {
  AppState.cart = [];
  const discEl = document.getElementById("cart-disc-pct");
  const paidEl = document.getElementById("cart-paid");
  if (discEl) discEl.value = "0";
  if (paidEl) paidEl.value = "0";
  renderCart();
  renderSearch();
}

function getCartTotals() {
  const subtotal = AppState.cart.reduce((sum, it) => sum + Number(it.qty || 0) * Number(it.sell_price || 0), 0);
  const discPct = Math.max(0, Math.min(100, Number(document.getElementById("cart-disc-pct")?.value || 0)));
  const discAmt = subtotal * (discPct / 100);
  const total = Math.max(0, subtotal - discAmt);
  return {
    subtotal: Number(subtotal.toFixed(2)),
    discPct,
    discAmt: Number(discAmt.toFixed(2)),
    total: Number(total.toFixed(2))
  };
}

function isCheckoutPaymentValid() {
  if (!AppState.cart.length) return false;
  const { total } = getCartTotals();
  const paidRaw = String(document.getElementById("cart-paid")?.value ?? "").trim();
  if (paidRaw === "") return false;
  const paid = Number(paidRaw);
  if (isNaN(paid) || paid <= 0) return false;
  return paid + 1e-6 >= total;
}

function updateCheckoutButtonsState() {
  const canCheckout = isCheckoutPaymentValid();
  document.querySelectorAll(".checkout-actions button").forEach((btn) => {
    btn.disabled = !canCheckout;
  });
}

function renderCart() {
  const tbody = document.getElementById("cart-body");
  if (!tbody) return;

  if (!AppState.cart.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="center">Cart is empty</td></tr>`;
  } else {
    tbody.innerHTML = AppState.cart
      .map((it, idx) => {
        const lineTotal = Number(it.qty || 0) * Number(it.sell_price || 0);
        return `
          <tr>
            <td><strong>${escapeHtml(it.name)}</strong></td>
            <td>
              <div class="row-gap">
                <button type="button" class="btn sm" onclick="updateCartQty(${idx}, -1)">-</button>
                <input type="number" step="0.01" min="0.01" value="${it.qty}" style="width:64px;padding:4px 6px;text-align:center;" onchange="updateCartQty(${idx}, this.value, true)">
                <button type="button" class="btn sm" onclick="updateCartQty(${idx}, 1)">+</button>
              </div>
            </td>
            <td>${escapeHtml(formatMoney(it.sell_price))}</td>
            <td><strong>${escapeHtml(formatMoney(lineTotal))}</strong></td>
            <td><button type="button" class="btn sm danger" onclick="removeCartItem(${idx})">×</button></td>
          </tr>
        `;
      })
      .join("");
  }

  const { subtotal, discAmt, total } = getCartTotals();
  const subEl = document.getElementById("cart-sub");
  const discAmtEl = document.getElementById("cart-disc-amt");
  const totEl = document.getElementById("cart-total");

  if (subEl) subEl.textContent = formatMoney(subtotal);
  if (discAmtEl) discAmtEl.textContent = formatMoney(discAmt);
  if (totEl) totEl.textContent = formatMoney(total);

  updateBillBalance();
}

function setQuickPaid(amount) {
  const paidEl = document.getElementById("cart-paid");
  if (!paidEl) return;
  const current = Number(paidEl.value || 0);
  paidEl.value = (current + Number(amount)).toFixed(2);
  updateBillBalance();
}

function setExactPaid() {
  const paidEl = document.getElementById("cart-paid");
  if (!paidEl) return;
  const { total } = getCartTotals();
  paidEl.value = total.toFixed(2);
  updateBillBalance();
}

function updateBillBalance() {
  const { total } = getCartTotals();
  const paid = Number(document.getElementById("cart-paid")?.value || 0);
  const diff = Number((paid - total).toFixed(2));
  const labelEl = document.getElementById("cart-bal-label");
  const balEl = document.getElementById("cart-balance");

  if (labelEl) labelEl.textContent = diff < 0 ? "Due / Balance" : "Change";
  if (balEl) balEl.textContent = formatMoney(Math.abs(diff));

  updateCheckoutButtonsState();
}

// -------------------- HELD BILLS --------------------
async function loadHeldBills() {
  AppState.heldBills = await apiRequest("/held-bills");
}

function renderHeldBills() {
  const countEl = document.getElementById("held-count");
  const listEl = document.getElementById("held-list");
  if (countEl) countEl.textContent = String(AppState.heldBills.length);
  if (!listEl) return;

  if (!AppState.heldBills.length) {
    listEl.innerHTML = "";
    return;
  }

  listEl.innerHTML = AppState.heldBills
    .map((b) => `
      <div class="row-gap" style="background:var(--br-yellow-soft);border:1.5px solid var(--br-yellow-dark);padding:6px 10px;border-radius:8px;">
        <span style="font-size:0.82rem;font-weight:700;">${escapeHtml(b.label)}</span>
        <button type="button" class="btn sm primary" onclick="recallHeldBill(${b.id})">Recall</button>
        <button type="button" class="btn sm danger" onclick="discardHeldBill(${b.id})">×</button>
      </div>
    `)
    .join("");
}

async function holdCurrentBill() {
  if (!AppState.cart.length) {
    alert("Cart is empty.");
    return;
  }
  try {
    await apiRequest("/held-bills", {
      method: "POST",
      body: JSON.stringify({
        items: AppState.cart,
        discount_pct: Number(document.getElementById("cart-disc-pct")?.value || 0),
        pay_method: document.getElementById("cart-pay-method")?.value || "cash",
        paid_amt: Number(document.getElementById("cart-paid")?.value || 0)
      })
    });
    AppState.cart = [];
    const discEl = document.getElementById("cart-disc-pct");
    const paidEl = document.getElementById("cart-paid");
    if (discEl) discEl.value = "0";
    if (paidEl) paidEl.value = "0";
    await loadHeldBills();
    renderHeldBills();
    renderCart();
    renderSearch();
  } catch (err) {
    alert(err.message);
  }
}

async function recallHeldBill(id) {
  const bill = AppState.heldBills.find((b) => b.id === id);
  if (!bill) return;
  try {
    const items = JSON.parse(bill.cart_json || "[]");
    AppState.cart = items;
    if (document.getElementById("cart-disc-pct")) document.getElementById("cart-disc-pct").value = bill.discount_pct || 0;
    if (document.getElementById("cart-pay-method")) document.getElementById("cart-pay-method").value = bill.pay_method || "cash";
    if (document.getElementById("cart-paid")) document.getElementById("cart-paid").value = bill.paid_amt || 0;
    await apiRequest(`/held-bills/${id}`, { method: "DELETE" });
    await loadHeldBills();
    renderHeldBills();
    renderCart();
    renderSearch();
  } catch (err) {
    alert(err.message);
  }
}

async function discardHeldBill(id) {
  try {
    await apiRequest(`/held-bills/${id}`, { method: "DELETE" });
    await loadHeldBills();
    renderHeldBills();
    renderSearch();
  } catch (err) {
    alert(err.message);
  }
}

// -------------------- CHECKOUT & RECEIPT PRINT --------------------
async function checkout(shouldPrint) {
  if (!AppState.cart.length) {
    alert("Add items to the bill first.");
    return;
  }

  if (!isCheckoutPaymentValid()) {
    updateCheckoutButtonsState();
    return;
  }

  const { total } = getCartTotals();
  const discPct = Number(document.getElementById("cart-disc-pct")?.value || 0);
  const payMethod = document.getElementById("cart-pay-method")?.value || "cash";
  const paidRaw = document.getElementById("cart-paid")?.value;
  const paid = paidRaw === "" || paidRaw === undefined ? 0 : Number(paidRaw);

  if (paid <= 0 || paid + 1e-6 < total) {
    updateCheckoutButtonsState();
    return;
  }

  try {
    const res = await apiRequest("/sales", {
      method: "POST",
      body: JSON.stringify({
        items: AppState.cart,
        discount_pct: discPct,
        payment_method: payMethod,
        paid
      })
    });

    AppState.lastSalePayload = res;
    if (shouldPrint) {
      printSaleReceipt(res.sale, res.items);
    }

    AppState.cart = [];
    const discEl = document.getElementById("cart-disc-pct");
    const paidEl = document.getElementById("cart-paid");
    if (discEl) discEl.value = "0";
    if (paidEl) paidEl.value = "0";
    await Promise.all([loadProducts(), loadHeldBills()]);
    renderHeldBills();
    renderCart();
    renderSearch();
    alert(`Sale #${res.id} completed!`);
  } catch (err) {
    alert(err.message);
  }
}

function printSaleReceipt(sale, items) {
  const s = AppState.settings;
  applyLogoToReceipt();
  applyPrintSizes();

  const rShop = document.getElementById("r-shop");
  const rContact = document.getElementById("r-contact");
  const rAddress = document.getElementById("r-address");
  const rMeta = document.getElementById("r-meta");
  const rItems = document.getElementById("r-items");
  const rTotals = document.getElementById("r-totals");

  if (rShop) rShop.textContent = s.shop_name || "SHOP RECEIPT";
  if (rContact) rContact.textContent = [s.shop_phone, s.shop_email].filter(Boolean).join(" | ");
  if (rAddress) {
    rAddress.textContent = [s.shop_address, s.shop_city, s.shop_state, s.shop_zip, s.shop_country]
      .filter(Boolean)
      .join(", ");
  }

  if (rMeta) {
    rMeta.innerHTML = `
      <div>Invoice #: <strong>${sale.id}</strong></div>
      <div>Date: ${escapeHtml(formatDateTimeBySetting(sale.created_at))}</div>
      <div>Method: ${escapeHtml((sale.payment_method || "cash").toUpperCase())}</div>
    `;
  }

  if (rItems) {
    rItems.innerHTML = (items || [])
      .map((it) => {
        const qty = Number(it.qty || 0);
        const lineTotal = Number(it.line_total ?? qty * Number(it.unit_price ?? it.sell_price ?? 0));
        const unitPrice = Number(it.unit_price ?? it.sell_price ?? (qty > 0 ? lineTotal / qty : 0));
        return `
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;margin-bottom:4px;">
            <div>
              <div><strong>${escapeHtml(it.product_name)}</strong></div>
              <div style="font-size:0.82em;">${qty} × ${escapeHtml(formatMoney(unitPrice))} (Unit)</div>
            </div>
            <div style="font-weight:700;">${escapeHtml(formatMoney(lineTotal))}</div>
          </div>
        `;
      })
      .join("");
  }

  const discPct = extractSaleDiscountPct(sale);

  if (rTotals) {
    rTotals.innerHTML = `
      <div style="display:flex;justify-content:space-between;"><span>Subtotal:</span><span>${escapeHtml(formatMoney(sale.subtotal))}</span></div>
      <div style="display:flex;justify-content:space-between;"><span>Discount (${discPct}%):</span><span>-${escapeHtml(formatMoney(sale.discount_amt))}</span></div>
      <div style="display:flex;justify-content:space-between;font-weight:bold;"><span>Grand Total:</span><span>${escapeHtml(formatMoney(sale.total))}</span></div>
      <div style="display:flex;justify-content:space-between;"><span>Paid:</span><span>${escapeHtml(formatMoney(sale.paid))}</span></div>
      <div style="display:flex;justify-content:space-between;"><span>Change:</span><span>${escapeHtml(formatMoney(Math.max(0, Number(sale.change_amt || 0))))}</span></div>
    `;
  }

  window.print();
}

// -------------------- RETURN RECEIPT PRINT & INVOICE VALIDATION HELPERS --------------------
function cleanInvoiceId(rawInv) {
  return String(rawInv ?? "")
    .trim()
    .replace(/^#/, "")
    .replace(/^(inv|invoice)[-_:\s]*/i, "")
    .trim();
}

function extractSaleDiscountPct(sale) {
  if (!sale || typeof sale !== "object") return 0;
  const direct = sale.discount_pct ?? sale.discount_percent ?? sale.discount ?? sale.disc_pct;
  if (direct !== undefined && direct !== null && direct !== "") {
    const num = Number(direct);
    if (!isNaN(num) && num > 0) return Math.min(100, num);
  }
  const subtotal = Number(sale.subtotal || 0);
  const discAmt = Number(sale.discount_amt ?? sale.discount_amount ?? 0);
  if (subtotal > 0 && discAmt > 0) {
    return Number(Math.min(100, (discAmt / subtotal) * 100).toFixed(2));
  }
  return 0;
}

function resolveSaleFromResponse(saleData) {
  if (!saleData || typeof saleData !== "object") return { sale: null, items: [] };
  const wrapper = saleData.data && typeof saleData.data === "object" ? saleData.data : saleData;
  const sale = wrapper.sale || (wrapper.id !== undefined ? wrapper : null);
  const items = Array.isArray(wrapper.items)
    ? wrapper.items
    : Array.isArray(saleData.items)
    ? saleData.items
    : [];
  return { sale, items };
}

async function fetchSaleByInvoiceNumber(rawInvId) {
  const cleaned = cleanInvoiceId(rawInvId);
  const candidates = Array.from(new Set([String(rawInvId || "").trim(), cleaned].filter(Boolean)));

  for (const cand of candidates) {
    try {
      const data = await apiRequest(`/sales/${encodeURIComponent(cand)}`);
      const resolved = resolveSaleFromResponse(data);
      if (resolved.sale) return resolved;
    } catch (_) {}
  }

  if (AppState.lastReportData && Array.isArray(AppState.lastReportData.sales)) {
    const found = AppState.lastReportData.sales.find(
      (s) => String(s.id) === cleaned || String(s.id) === String(rawInvId || "").trim()
    );
    if (found) return { sale: found, items: [] };
  }

  return { sale: null, items: [] };
}

function getInvoiceItemRemainingQty(items, prodId) {
  const matchedItem = (items || []).find((it) => Number(it.product_id) === Number(prodId));
  if (!matchedItem) {
    return { found: false, item: null, soldQty: 0, returnedQty: 0, remainingQty: 0 };
  }
  const soldQty = Number(matchedItem.qty || 0);
  const returnedQty = Number(matchedItem.returned_qty || 0);
  const remainingQty = Math.max(0, Number((soldQty - returnedQty).toFixed(2)));
  return { found: true, item: matchedItem, soldQty, returnedQty, remainingQty };
}

function calculateDiscountedReturn(grossAmount, discountPct) {
  const gross = Math.max(0, Number(grossAmount || 0));
  const pct = Math.max(0, Math.min(100, Number(discountPct || 0)));
  const discountDeducted = Number((gross * (pct / 100)).toFixed(2));
  const netRefund = Number(Math.max(0, gross - discountDeducted).toFixed(2));
  return {
    grossAmount: Number(gross.toFixed(2)),
    discountPct: pct,
    discountDeducted,
    netRefund
  };
}

function printReturnReceipt(returnInfo) {
  const s = AppState.settings;
  applyLogoToReceipt();
  applyPrintSizes();

  const rShop = document.getElementById("r-shop");
  const rContact = document.getElementById("r-contact");
  const rAddress = document.getElementById("r-address");
  const rMeta = document.getElementById("r-meta");
  const rItems = document.getElementById("r-items");
  const rTotals = document.getElementById("r-totals");

  if (rShop) rShop.textContent = `${s.shop_name || "SHOP POS"} - RETURN INVOICE`;
  if (rContact) rContact.textContent = [s.shop_phone, s.shop_email].filter(Boolean).join(" | ");
  if (rAddress) {
    rAddress.textContent = [s.shop_address, s.shop_city, s.shop_state, s.shop_zip, s.shop_country]
      .filter(Boolean)
      .join(", ");
  }

  const returnIdText = returnInfo.returnId ? `Return #: <strong>${escapeHtml(returnInfo.returnId)}</strong>` : "Return Receipt";
  const invText = returnInfo.invoiceId ? `<div>Original Invoice #: <strong>${escapeHtml(returnInfo.invoiceId)}</strong></div>` : "";

  if (rMeta) {
    rMeta.innerHTML = `
      <div>${returnIdText}</div>
      ${invText}
      <div>Date: ${escapeHtml(formatDateTimeBySetting(returnInfo.createdAt || new Date()))}</div>
    `;
  }

  const items = Array.isArray(returnInfo.items) ? returnInfo.items : [];
  if (rItems) {
    rItems.innerHTML = items
      .map((it) => {
        const qty = Number(it.qty || 0);
        const unitPrice = Number(it.unit_price ?? it.sell_price ?? 0);
        const lineGross = Number(it.gross_total ?? qty * unitPrice);
        return `
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;margin-bottom:4px;">
            <div>
              <div><strong>${escapeHtml(it.product_name || "Item")}</strong></div>
              <div style="font-size:0.82em;">Returned: ${qty} × ${escapeHtml(formatMoney(unitPrice))} (Unit)</div>
            </div>
            <div style="font-weight:700;">${escapeHtml(formatMoney(lineGross))}</div>
          </div>
        `;
      })
      .join("");
  }

  const grossAmt = Number(returnInfo.grossAmount || 0);
  const discPct = Number(returnInfo.discountPct || 0);
  const discDeducted = Number(returnInfo.discountDeducted || 0);
  const netRefund = Number(returnInfo.netRefund ?? grossAmt - discDeducted);

  if (rTotals) {
    rTotals.innerHTML = `
      <div style="display:flex;justify-content:space-between;"><span>Return Gross:</span><span>${escapeHtml(formatMoney(grossAmt))}</span></div>
      <div style="display:flex;justify-content:space-between;"><span>Sale Discount (${discPct}%):</span><span>-${escapeHtml(formatMoney(discDeducted))}</span></div>
      <div style="display:flex;justify-content:space-between;font-weight:bold;"><span>Net Refund:</span><span>${escapeHtml(formatMoney(netRefund))}</span></div>
    `;
  }

  window.print();
}

// -------------------- COUNTER RETURN --------------------
function toggleCounterReturn() {
  const box = document.getElementById("counter-return-box");
  if (!box) return;
  box.classList.toggle("hidden");
  if (!box.classList.contains("hidden")) {
    document.getElementById("ret-prod-search")?.focus();
  }
}

function handleReturnSearchInput() {
  const q = (document.getElementById("ret-prod-search")?.value || "").trim().toLowerCase();
  const resBox = document.getElementById("ret-search-results");
  if (!resBox) return;

  if (!q) {
    resBox.classList.add("hidden");
    resBox.innerHTML = "";
    return;
  }

  const matches = AppState.products.filter(
    (p) => p.name.toLowerCase().includes(q) || (p.barcode || "").toLowerCase().includes(q)
  );

  if (!matches.length) {
    resBox.classList.remove("hidden");
    resBox.innerHTML = `<div style="padding:8px;">No product found</div>`;
    return;
  }

  resBox.classList.remove("hidden");
  resBox.innerHTML = matches
    .slice(0, 12)
    .map((p) => `
      <div style="padding:8px 10px;cursor:pointer;border-bottom:1px solid #eee;" onclick="selectReturnProduct(${p.id})">
        <strong>${escapeHtml(p.name)}</strong> (${escapeHtml(p.barcode)}) - ${escapeHtml(formatMoney(p.sell_price))}
      </div>
    `)
    .join("");
}

function selectReturnProduct(prodId) {
  const p = AppState.products.find((x) => x.id === prodId);
  if (!p) return;
  document.getElementById("ret-prod-id").value = p.id;
  document.getElementById("ret-prod-search").value = p.name;
  document.getElementById("ret-selected-name").textContent = p.name;
  document.getElementById("ret-selected-meta").textContent = `Barcode: ${p.barcode} | Price: ${formatMoney(p.sell_price)}`;
  document.getElementById("ret-selected-info")?.classList.remove("hidden");
  document.getElementById("ret-search-results")?.classList.add("hidden");
  document.getElementById("ret-qty")?.focus();
}

function handleReturnSearchKeydown(event) {
  if (event.key === "Enter") {
    event.preventDefault();
    const q = (document.getElementById("ret-prod-search")?.value || "").trim().toLowerCase();
    const exact = AppState.products.find((p) => (p.barcode || "").toLowerCase() === q);
    if (exact) {
      selectReturnProduct(exact.id);
    }
  }
}

function handleReturnQtyKeydown(event) {
  if (event.key === "Enter") {
    event.preventDefault();
    processCounterReturn();
  }
}

async function processCounterReturn() {
  const rawInvId = document.getElementById("ret-inv-id")?.value.trim() || "";
  const cleanedInvId = cleanInvoiceId(rawInvId);
  const prodId = Number(document.getElementById("ret-prod-id")?.value || 0);
  const qty = Number(document.getElementById("ret-qty")?.value || 0);

  if (!prodId || isNaN(qty) || qty <= 0) {
    alert("Select a product and enter a valid return quantity.");
    return;
  }

  if (!cleanedInvId) {
    alert("Please enter the original Invoice # to verify sold quantity and sale discount.");
    return;
  }

  const { sale, items } = await fetchSaleByInvoiceNumber(cleanedInvId);
  if (!sale) {
    alert(`Invoice #${cleanedInvId} not found. Please check the invoice number.`);
    return;
  }

  const itemCheck = getInvoiceItemRemainingQty(items, prodId);
  if (!itemCheck.found) {
    alert(`This product is not part of Invoice #${cleanedInvId}.`);
    return;
  }

  if (itemCheck.remainingQty <= 0) {
    alert(`All ${itemCheck.soldQty} units of "${itemCheck.item.product_name}" on Invoice #${cleanedInvId} have already been returned.`);
    return;
  }

  if (qty > itemCheck.remainingQty) {
    alert(`Cannot return ${qty}. Only ${itemCheck.remainingQty} remaining out of ${itemCheck.soldQty} sold on Invoice #${cleanedInvId}.`);
    return;
  }

  const prod = AppState.products.find((x) => Number(x.id) === prodId);
  const itSoldQty = Number(itemCheck.item.qty || 0);
  const itTotal = Number(itemCheck.item.line_total || 0);
  const unitPrice = Number(
    itemCheck.item.unit_price ??
      itemCheck.item.sell_price ??
      (itSoldQty > 0 ? itTotal / itSoldQty : prod?.sell_price || 0)
  );
  const saleDiscountPct = extractSaleDiscountPct(sale);

  const grossReturn = Number((qty * unitPrice).toFixed(2));
  const calc = calculateDiscountedReturn(grossReturn, saleDiscountPct);

  try {
    const res = await apiRequest("/returns", {
      method: "POST",
      body: JSON.stringify({
        invoice_id: cleanedInvId,
        product_id: prodId,
        qty,
        discount_pct: calc.discountPct,
        net_refund: calc.netRefund
      })
    });

    const finalRefund = calc.discountPct > 0 ? calc.netRefund : Number(res.refund ?? calc.netRefund);

    printReturnReceipt({
      returnId: res.id || res.return_id || "",
      invoiceId: cleanedInvId,
      createdAt: new Date(),
      items: [
        {
          product_name: itemCheck.item.product_name || prod?.name || `Product #${prodId}`,
          qty,
          unit_price: unitPrice,
          gross_total: grossReturn
        }
      ],
      grossAmount: grossReturn,
      discountPct: calc.discountPct,
      discountDeducted: calc.discountDeducted,
      netRefund: finalRefund
    });

    document.getElementById("ret-inv-id").value = "";
    document.getElementById("ret-prod-id").value = "";
    document.getElementById("ret-prod-search").value = "";
    document.getElementById("ret-qty").value = "";
    document.getElementById("ret-selected-info")?.classList.add("hidden");
    await loadProducts();
    renderSearch();
    alert(`Return processed! Net Refund (${calc.discountPct}% sale discount deducted): ${formatMoney(finalRefund)}`);
  } catch (err) {
    alert(err.message);
  }
}

// -------------------- EXPENSES & OTHER INCOME --------------------
async function loadExpenses() {
  AppState.expenses = await apiRequest("/expenses");
  renderExpensesTable();
}

function renderExpensesTable() {
  const rows = AppState.expenses || [];
  const tbody = document.getElementById("expense-body");
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="center">No expenses recorded.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows
    .map((r) => `
      <tr>
        <td>${escapeHtml(formatDateTimeBySetting(r.created_at || r.entry_date))}</td>
        <td><strong>${escapeHtml(r.title)}</strong></td>
        <td>${escapeHtml((r.method || "cash").toUpperCase())}</td>
        <td>${escapeHtml(r.note || "-")}</td>
        <td><strong>${escapeHtml(formatMoney(r.amount))}</strong></td>
      </tr>
    `)
    .join("");
}

async function addExpense(event) {
  event.preventDefault();
  const payload = {
    title: document.getElementById("e-title")?.value.trim(),
    amount: Number(document.getElementById("e-amount")?.value || 0),
    method: document.getElementById("e-method")?.value || "cash",
    note: document.getElementById("e-note")?.value.trim() || ""
  };
  try {
    await apiRequest("/expenses", { method: "POST", body: JSON.stringify(payload) });
    event.target.reset();
    await loadExpenses();
  } catch (err) {
    alert(err.message);
  }
}

async function loadOtherIncome() {
  AppState.otherIncome = await apiRequest("/other-income");
  renderOtherIncomeTable();
}

function renderOtherIncomeTable() {
  const rows = AppState.otherIncome || [];
  const tbody = document.getElementById("income-body");
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="center">No other income recorded.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows
    .map((r) => `
      <tr>
        <td>${escapeHtml(formatDateTimeBySetting(r.created_at || r.entry_date))}</td>
        <td><strong>${escapeHtml(r.title)}</strong></td>
        <td>${escapeHtml((r.method || "cash").toUpperCase())}</td>
        <td>${escapeHtml(r.note || "-")}</td>
        <td><strong>${escapeHtml(formatMoney(r.amount))}</strong></td>
      </tr>
    `)
    .join("");
}

async function addOtherIncome(event) {
  event.preventDefault();
  const payload = {
    title: document.getElementById("inc-title")?.value.trim(),
    amount: Number(document.getElementById("inc-amount")?.value || 0),
    method: document.getElementById("inc-method")?.value || "cash",
    note: document.getElementById("inc-note")?.value.trim() || ""
  };
  try {
    await apiRequest("/other-income", { method: "POST", body: JSON.stringify(payload) });
    event.target.reset();
    await loadOtherIncome();
    if (AppState.lastReportData) {
      renderReportSummaryAndInvoices();
    }
  } catch (err) {
    alert(err.message);
  }
}

// -------------------- REPORTS --------------------
function resetReportDates() {
  const today = toIsoDateLocal();
  const fromEl = document.getElementById("rep-from");
  const toEl = document.getElementById("rep-to");
  if (fromEl) fromEl.value = today;
  if (toEl) toEl.value = today;
  updateDateFormatPreviewHints();
  runDateReport();
}

function renderReportSummaryAndInvoices() {
  const data = AppState.lastReportData;
  if (!data) return;

  const fromDate = document.getElementById("rep-from")?.value || "";
  const toDate = document.getElementById("rep-to")?.value || "";
  const method = (document.getElementById("rep-method")?.value || "all").toLowerCase();

  const filteredIncome = (AppState.otherIncome || []).filter((inc) => {
    const incMethod = String(inc.method || "cash").toLowerCase();
    const matchMethod = method === "all" || incMethod === method;
    const matchDate = isWithinDateRange(inc.created_at || inc.entry_date, fromDate, toDate);
    return matchMethod && matchDate;
  });

  const otherIncomeTotal = filteredIncome.reduce((sum, inc) => sum + Number(inc.amount || 0), 0);
  const baseSales = Number(data.period_sales || 0);
  const baseExpenses = Number(data.period_expenses || 0);

  const revEl = document.getElementById("rep-rev");
  const expEl = document.getElementById("rep-exp");
  const profEl = document.getElementById("rep-prof");
  const stockValEl = document.getElementById("rep-stock-val");

  if (revEl) {
    revEl.innerHTML = `
      <div>${escapeHtml(formatMoney(baseSales))}</div>
      <div style="font-size:0.82rem;font-weight:700;color:var(--br-green-dark);margin-top:4px;">
        Other Income: ${escapeHtml(formatMoney(otherIncomeTotal))}
      </div>
    `;
  }

  if (expEl) expEl.textContent = formatMoney(baseExpenses);
  if (profEl) profEl.textContent = formatMoney(baseSales + otherIncomeTotal - baseExpenses);
  if (stockValEl) stockValEl.textContent = formatMoney(data.stock_value);

  const tbody = document.getElementById("sales-body");
  if (!tbody) return;

  const sales = data.sales || [];
  if (!sales.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="center">No invoices in selected range.</td></tr>`;
    return;
  }

  tbody.innerHTML = sales
    .map((s) => `
      <tr>
        <td><strong>#${s.id}</strong></td>
        <td>${escapeHtml(formatDateTimeBySetting(s.created_at || s.sale_date))}</td>
        <td>${escapeHtml(s.buyer_name || "Walk-in Customer")}</td>
        <td>${escapeHtml((s.payment_method || "cash").toUpperCase())}</td>
        <td><strong>${escapeHtml(formatMoney(s.total))}</strong></td>
        <td>${escapeHtml(formatMoney(s.paid))}</td>
        <td>
          <div class="row-gap">
            <button type="button" class="btn sm" onclick="viewSaleDetail(${s.id})">View</button>
            <button type="button" class="btn sm success" onclick="reprintSale(${s.id})">Print</button>
          </div>
        </td>
      </tr>
    `)
    .join("");
}

async function runDateReport() {
  const fromDate = document.getElementById("rep-from")?.value || "";
  const toDate = document.getElementById("rep-to")?.value || "";
  const method = document.getElementById("rep-method")?.value || "all";

  updateDateFormatPreviewHints();

  try {
    const qs = new URLSearchParams({ from_date: fromDate, to_date: toDate, method }).toString();
    const [data] = await Promise.all([
      apiRequest(`/reports?${qs}`),
      loadOtherIncome()
    ]);
    AppState.lastReportData = data;
    renderReportSummaryAndInvoices();
  } catch (err) {
    alert(err.message);
  }
}

async function viewSaleDetail(saleId) {
  try {
    const rawData = await apiRequest(`/sales/${saleId}`);
    const { sale, items } = resolveSaleFromResponse(rawData);
    const box = document.getElementById("sale-items-box");
    const panel = document.getElementById("sale-detail");
    if (!box || !panel || !sale) return;

    const saleDiscPct = extractSaleDiscountPct(sale);

    const rows = (items || [])
      .map((it) => {
        const rem = Math.max(0, Number(it.qty) - Number(it.returned_qty || 0));
        return `
          <tr>
            <td>${escapeHtml(it.product_name)}</td>
            <td>${Number(it.qty)}</td>
            <td>${Number(it.returned_qty || 0)}</td>
            <td>${escapeHtml(formatMoney(it.unit_price))}</td>
            <td>${escapeHtml(formatMoney(it.line_total))}</td>
            <td>
              ${rem > 0 && it.product_id ? `
                <button type="button" class="btn sm warn" onclick="returnFromInvoice(${saleId}, ${it.product_id}, ${rem})">Return</button>
              ` : "-"}
            </td>
          </tr>
        `;
      })
      .join("");

    box.innerHTML = `
      <div class="mb-2">
        <strong>Invoice #${saleId}</strong> — ${escapeHtml(formatDateTimeBySetting(sale.created_at))}
        ${saleDiscPct > 0 ? `<span style="margin-left:8px;">(Invoice Discount: <strong>${saleDiscPct}%</strong>)</span>` : ""}
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th>Sold</th>
              <th>Returned</th>
              <th>Price</th>
              <th>Total</th>
              <th>Return</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
    panel.classList.remove("hidden");
  } catch (err) {
    alert(err.message);
  }
}

async function returnFromInvoice(saleId, prodId, maxQty) {
  const qtyStr = prompt(`Enter return qty (Max: ${maxQty}):`, String(maxQty));
  if (!qtyStr) return;
  const qty = Number(qtyStr);
  if (isNaN(qty) || qty <= 0) {
    alert("Invalid return quantity.");
    return;
  }

  let unitPrice = 0;
  let productName = `Product #${prodId}`;
  let saleDiscountPct = 0;

  const { sale, items } = await fetchSaleByInvoiceNumber(saleId);
  if (!sale) {
    alert(`Invoice #${cleanInvoiceId(saleId)} not found.`);
    return;
  }

  const itemCheck = getInvoiceItemRemainingQty(items, prodId);
  const allowedMax = itemCheck.found ? itemCheck.remainingQty : Number(maxQty);

  if (allowedMax <= 0 || qty > allowedMax) {
    alert(`Cannot return ${qty}. Maximum returnable quantity is ${allowedMax}.`);
    return;
  }

  saleDiscountPct = extractSaleDiscountPct(sale);
  if (itemCheck.found && itemCheck.item) {
    const itQty = Number(itemCheck.item.qty || 0);
    const itTotal = Number(itemCheck.item.line_total || 0);
    unitPrice = Number(
      itemCheck.item.unit_price ??
        itemCheck.item.sell_price ??
        (itQty > 0 ? itTotal / itQty : 0)
    );
    productName = itemCheck.item.product_name || productName;
  }

  const grossReturn = Number((qty * unitPrice).toFixed(2));
  const calc = calculateDiscountedReturn(grossReturn, saleDiscountPct);

  try {
    const res = await apiRequest("/returns", {
      method: "POST",
      body: JSON.stringify({
        invoice_id: cleanInvoiceId(saleId),
        product_id: prodId,
        qty,
        discount_pct: calc.discountPct,
        net_refund: calc.netRefund
      })
    });

    const finalRefund = calc.discountPct > 0 ? calc.netRefund : Number(res.refund ?? calc.netRefund);

    printReturnReceipt({
      returnId: res.id || res.return_id || "",
      invoiceId: cleanInvoiceId(saleId),
      createdAt: new Date(),
      items: [
        {
          product_name: productName,
          qty,
          unit_price: unitPrice,
          gross_total: grossReturn
        }
      ],
      grossAmount: grossReturn,
      discountPct: calc.discountPct,
      discountDeducted: calc.discountDeducted,
      netRefund: finalRefund
    });

    await viewSaleDetail(saleId);
    await runDateReport();
    alert(`Return completed! Net Refund (${calc.discountPct}% sale discount deducted): ${formatMoney(finalRefund)}`);
  } catch (err) {
    alert(err.message);
  }
}

async function reprintSale(saleId) {
  try {
    const rawData = await apiRequest(`/sales/${saleId}`);
    const { sale, items } = resolveSaleFromResponse(rawData);
    if (!sale) throw new Error("Sale details not found.");
    printSaleReceipt(sale, items);
  } catch (err) {
    alert(err.message);
  }
}
