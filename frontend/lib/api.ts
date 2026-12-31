import axios, { AxiosError, AxiosRequestConfig } from "axios";
import { beginWaking, endWaking, sleep } from "@/lib/serverWake";

// Resolve where the browser should reach the API.
//
// NEXT_PUBLIC_API_URL is baked into the JS bundle at BUILD time, so a
// hardcoded "http://localhost:8000/api/v1" only ever works on the one
// laptop that built the container — every other laptop or phone opening
// the site over the network has its own "localhost", which isn't running
// anything, so every single API call (every button) silently fails there.
//
// Fix: if the env var isn't explicitly set to something other than
// localhost, derive the API host from whatever host the browser actually
// used to load the page. A phone that opened http://192.168.1.50:3000
// will then correctly call http://192.168.1.50:8000/api/v1 — no per-device
// config needed. This only runs in the browser; on the server it falls
// back to the env var (or localhost) since there's no window there.
// Only ever derive the API host when the page itself was opened from a
// localhost / private-LAN address. The previous version derived it whenever
// NEXT_PUBLIC_API_URL was unset — which on Vercel meant the browser called
// https://your-app.vercel.app:8000/api/v1. Nothing listens on port 8000 there,
// so every request (login included) failed with a connection error and no
// server log to explain it. On a public host we now fall back to the
// configured value and warn loudly instead of guessing.
const PRIVATE_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

function resolveApiUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL;
  const isLocalhostDefault =
    !configured || /^https?:\/\/localhost(:|\/|$)/.test(configured);

  if (typeof window !== "undefined" && isLocalhostDefault) {
    if (PRIVATE_HOST.test(window.location.hostname)) {
      return `${window.location.protocol}//${window.location.hostname}:8000/api/v1`;
    }
    console.error(
      "NEXT_PUBLIC_API_URL is not set for this deployment. Set it to your " +
        "Render backend URL (e.g. https://<service>.onrender.com/api/v1) in " +
        "the Vercel project's Environment Variables and redeploy — API calls " +
        "will fail until you do."
    );
  }
  return configured || "http://localhost:8000/api/v1";
}

const API_URL = resolveApiUrl();

// Exported so components that use a raw fetch() (the public ChatWidget) hit
// exactly the same host as every axios call. Reading
// process.env.NEXT_PUBLIC_API_URL directly in a component bypasses
// resolveApiUrl() above, which is what made the chat widget call
// http://localhost:8000 from every phone/laptop on the LAN while the rest
// of the app worked fine.
export const API_BASE_URL = API_URL;

export const api = axios.create({
  baseURL: API_URL,
  headers: { "Content-Type": "application/json" },
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function getToken(key: "access_token" | "refresh_token"): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(key);
}

function setTokens(access: string, refresh: string): void {
  localStorage.setItem("access_token", access);
  localStorage.setItem("refresh_token", refresh);
}

function clearTokens(): void {
  localStorage.removeItem("access_token");
  localStorage.removeItem("refresh_token");
}

async function clearSessionAndRedirect(): Promise<void> {
  clearTokens();
  try {
    const { useAuthStore } = await import("@/stores");
    useAuthStore.getState().clearUser();
  } catch {
    // store import failed — tokens already cleared, redirect is enough
  }
  window.location.href = "/login";
}

// ── Request interceptor — attach access token ─────────────────────────────────

api.interceptors.request.use(
  (config) => {
    const token = getToken("access_token");
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
  },
  (error: AxiosError) => Promise.reject(error)
);

// ── Response interceptor — auto-refresh on 401 ────────────────────────────────

api.interceptors.response.use(
  (res) => res,
  async (error: AxiosError) => {
    const original = error.config as AxiosRequestConfig & { _retry?: boolean };

    // The auth endpoints must never go through the refresh-and-redirect path.
    //
    // /auth/login legitimately answers 401 for a wrong password. This
    // interceptor treated that like an expired session: with no refresh token
    // in localStorage it called clearSessionAndRedirect(), which does a full
    // `window.location.href = "/login"` page load. The form reset and the
    // "Invalid credentials" toast was destroyed before it could paint — so a
    // mistyped password looked exactly like "the login button does nothing".
    // /auth/refresh is excluded for the obvious reason: refreshing a failed
    // refresh is an infinite loop.
    const url = original?.url ?? "";
    const isAuthEndpoint =
      url.includes("/auth/login") ||
      url.includes("/auth/refresh") ||
      url.includes("/auth/register") ||
      url.includes("/auth/forgot-password") ||
      url.includes("/auth/reset-password");

    // Only attempt refresh once, and only on 401
    if (error.response?.status !== 401 || original._retry || isAuthEndpoint) {
      return Promise.reject(error);
    }

    original._retry = true;

    const refresh = getToken("refresh_token");

    if (!refresh) {
      await clearSessionAndRedirect();
      return Promise.reject(error);
    }

    try {
      const { data } = await axios.post(`${API_URL}/auth/refresh`, {
        refresh_token: refresh,
      });

      setTokens(data.access_token, data.refresh_token);

      if (original.headers) {
        original.headers.Authorization = `Bearer ${data.access_token}`;
      }

      return api(original);
    } catch (refreshError: unknown) {
      // Refresh failed — session is dead, boot the user
      await clearSessionAndRedirect();
      return Promise.reject(refreshError);
    }
  }
);

// ── Response interceptor — wait out a sleeping server ─────────────────────────
//
// The free host puts the API to sleep when nobody has used it for ~15 minutes.
// While it wakes, requests fail with no response at all, or with 502/503/504.
// READ requests (GET/HEAD) are safe to repeat, so they are retried here with a
// growing pause (about 80 seconds in total) and the "server is starting" banner
// is shown. Requests that change data (POST/PATCH/DELETE) are never repeated
// automatically — a repeated payment or invoice would be a real mistake — they
// fail once, exactly as before, and the person presses the button again.

const WAKE_RETRY_DELAYS_MS = [3000, 5000, 8000, 10000, 10000, 10000, 10000, 10000, 10000];

type WakeConfig = AxiosRequestConfig & { _wakeRetrying?: boolean };

function serverMaybeAsleep(error: AxiosError): boolean {
  if (axios.isCancel(error)) return false;
  if (!error.response) {
    // No answer at all. If the device itself is offline, waiting won't help.
    return typeof navigator === "undefined" || navigator.onLine !== false;
  }
  return [502, 503, 504].includes(error.response.status);
}

api.interceptors.response.use(
  (res) => res,
  async (error: AxiosError) => {
    const cfg = error.config as WakeConfig | undefined;
    const method = (cfg?.method || "get").toLowerCase();
    if (
      typeof window === "undefined" ||
      !cfg ||
      cfg._wakeRetrying ||
      (method !== "get" && method !== "head") ||
      !serverMaybeAsleep(error)
    ) {
      return Promise.reject(error);
    }

    cfg._wakeRetrying = true; // the repeats below must not start their own retry loop
    beginWaking();
    try {
      for (const delay of WAKE_RETRY_DELAYS_MS) {
        await sleep(delay);
        try {
          return await api.request(cfg);
        } catch (again) {
          if (!serverMaybeAsleep(again as AxiosError)) return Promise.reject(again);
        }
      }
      return Promise.reject(error);
    } finally {
      endWaking();
    }
  }
);

// ── Auth ──────────────────────────────────────────────────────────────────────

export const authApi = {
  register: (data: unknown) => api.post("/auth/register", data),
  login: (data: unknown) => api.post("/auth/login", data),
  loginVerify: (data: unknown) => api.post("/auth/login/verify", data),
  google: (idToken: string) => api.post("/auth/google", { id_token: idToken }),
  me: () => api.get("/auth/me"),
  verifyOtp: (data: unknown) => api.post("/auth/verify-otp", data),
  resendOtp: (channel: "phone" | "email") =>
    api.post("/auth/resend-otp", { channel }),
  forgotPassword: (identifier: string) =>
    api.post("/auth/forgot-password", { identifier }),
  resetPassword: (data: unknown) => api.post("/auth/reset-password", data),
  addresses: () => api.get("/auth/addresses"),
  addAddress: (data: unknown) => api.post("/auth/addresses", data),
  deleteAddress: (id: string) => api.delete(`/auth/addresses/${id}`),
};

// ── Staff (directors & secretaries) ─────────────────────────────────────────

// User management — admin manages anyone, a director manages secretaries.
// The list response includes `manageable_ids` so the UI can grey out rows the
// signed-in user isn't allowed to touch rather than offering an action that
// would come back 403.
export const usersApi = {
  list: (params?: Record<string, unknown>) => api.get("/auth/users", { params }),
  updateRole: (id: string, role: string) => api.patch(`/auth/users/${id}`, { role }),
  updateProfile: (id: string, data: { full_name?: string; phone?: string | null; email?: string | null }) =>
    api.patch(`/auth/users/${id}/profile`, data),
  updateStatus: (id: string, status: "active" | "inactive" | "suspended") =>
    api.patch(`/auth/users/${id}/status`, { status }),
  resetPassword: (id: string, new_password: string) =>
    api.post(`/auth/users/${id}/reset-password`, { new_password }),
  remove: (id: string) => api.delete(`/auth/users/${id}`),
};

export const staffApi = {
  // super_admin only
  listDirectors: () => api.get("/auth/staff/directors"),
  createDirector: (data: unknown) => api.post("/auth/staff/directors", data),
  // director (or super_admin)
  listSecretaries: () => api.get("/auth/staff/secretaries"),
  createSecretary: (data: unknown) => api.post("/auth/staff/secretaries", data),
};

// ── Proforma Invoices (secretary / director / admin) ────────────────────────

export const proformaApi = {
  list: (params?: Record<string, unknown>) =>
    api.get("/proforma-invoices", { params }),
  get: (id: string) => api.get(`/proforma-invoices/${id}`),
  create: (data: unknown) => api.post("/proforma-invoices", data),
  update: (id: string, data: unknown) =>
    api.patch(`/proforma-invoices/${id}`, data),
  // `payment` only matters when status is "paid": { paid_on, payment_method, payment_reference }.
  updateStatus: (id: string, status: string, payment?: Record<string, unknown>) =>
    api.patch(`/proforma-invoices/${id}/status`, { status, ...(payment ?? {}) }),
  remove: (id: string) => api.delete(`/proforma-invoices/${id}`),
  // Part payment (deposit): { amount_kes (cents), paid_on, method, reference, note }.
  releaseParts: (id: string) => api.post(`/proforma-invoices/${id}/release-parts`),
  addPayment: (id: string, data: Record<string, unknown>) =>
    api.post(`/proforma-invoices/${id}/payments`, data),
  // Correct a payment typed wrongly (amount, date, method, reference, note). Any staff member.
  editPayment: (id: string, paymentId: string, data: Record<string, unknown>) =>
    api.patch(`/proforma-invoices/${id}/payments/${paymentId}`, data),
  removePayment: (id: string, paymentId: string) =>
    api.delete(`/proforma-invoices/${id}/payments/${paymentId}`),
  // Blobs — used for download / print / "open in new tab" buttons.
  pdfBlob: (id: string) =>
    api.get(`/proforma-invoices/${id}/pdf`, { responseType: "blob" }),
  excelBlob: (id: string) =>
    api.get(`/proforma-invoices/${id}/export/excel`, { responseType: "blob" }),
  // One-line-per-invoice register — hard copy (PDF) / soft copy (Excel).
  registerPdfBlob: (params?: Record<string, unknown>) =>
    api.get("/proforma-invoices/register/pdf", { params, responseType: "blob" }),
  registerExcelBlob: (params?: Record<string, unknown>) =>
    api.get("/proforma-invoices/register/excel", { params, responseType: "blob" }),
};

// ── Debts: companies that still owe money on their proforma invoices ────────
// Open to every staff role.
export const debtsApi = {
  get: () => api.get("/debts"),
  // With a company name: that company's own statement; without: every company.
  pdfBlob: (company?: string) =>
    api.get("/debts/pdf", { responseType: "blob", params: company ? { company } : undefined }),
  excelBlob: (company?: string) =>
    api.get("/debts/excel", { responseType: "blob", params: company ? { company } : undefined }),
  // Money a company paid by cheque when it is not known which invoice it is for.
  addCheque: (payload: {
    customer_name: string; amount_kes: number; applies_to: "PARTS" | "SERVICES" | "UNKNOWN";
    paid_on?: string | null; reference?: string | null; note?: string | null;
  }) => api.post("/debts/cheques", payload),
  deleteCheque: (id: string) => api.delete(`/debts/cheques/${id}`),
  // Correct a company's name on all of its proforma invoices.
  renameCompany: (oldName: string, newName: string) =>
    api.post("/debts/rename-company", { old_name: oldName, new_name: newName }),
  // Delete a wrong proforma invoice of any status (director / administrator).
  deleteInvoice: (id: string) => api.delete(`/debts/invoices/${id}`),
  // Read a statement (Word, Excel, PDF, WPS, photo or pasted text) and list its invoices. Saves nothing.
  readStatement: (form: FormData) =>
    api.post("/debts/statement-read", form, { headers: { "Content-Type": "multipart/form-data" }, timeout: 120_000 }),
  // Load invoices from companies' statements of account (any staff role).
  loadStatement: (payload: {
    invoices: { customer_name: string; pi_number: string; invoice_date: string; total_kes: number }[];
    clear_old: boolean;
  }) => api.post("/debts/statement-load", payload),
};

// ── Analytics (director / admin full view, secretary: stock-status only) ──

export const analyticsApi = {
  // One role-shaped payload for the Overview page (secretaries get no money).
  dashboard: (params?: Record<string, unknown>) =>
    api.get("/analytics/dashboard", { params }),
  summary: (params?: Record<string, unknown>) =>
    api.get("/analytics/summary", { params }),
  stockStatus: (params?: Record<string, unknown>) =>
    api.get("/analytics/stock-status", { params }),
  // Shillings per US dollar - display conversion of buying prices only.
  exchangeRate: () => api.get("/analytics/exchange-rate"),
  setExchangeRate: (rate: number) => api.put("/analytics/exchange-rate", { rate }),
  demand: (params?: Record<string, unknown>) =>
    api.get("/analytics/demand", { params }),
  demandExcelBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/demand/excel", { params, responseType: "blob" }),
  demandPdfBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/demand/pdf", { params, responseType: "blob" }),
  // One company on its own: what it buys most and least. params carry `company` plus the demand filters.
  demandCompanyExcelBlob: (params: Record<string, unknown>) =>
    api.get("/analytics/demand/company/excel", { params, responseType: "blob" }),
  demandCompanyPdfBlob: (params: Record<string, unknown>) =>
    api.get("/analytics/demand/company/pdf", { params, responseType: "blob" }),
  customerPurchases: (params?: Record<string, unknown>) =>
    api.get("/analytics/customer-purchases", { params }),
  topParts: (params?: Record<string, unknown>) =>
    api.get("/analytics/top-parts", { params }),
  goodsReceived: (params?: Record<string, unknown>) =>
    api.get("/analytics/goods-received", { params }),
  goodsReceivedExcelBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/goods-received/export/excel", { params, responseType: "blob" }),
  goodsReceivedPdfBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/goods-received/pdf", { params, responseType: "blob" }),
  stockValueByCategory: () =>
    api.get("/analytics/stock-value"),
  stockValueExcelBlob: () =>
    api.get("/analytics/stock-value/export/excel", { responseType: "blob" }),
  stockValuePdfBlob: () =>
    api.get("/analytics/stock-value/pdf", { responseType: "blob" }),
  stockMovements: (params?: Record<string, unknown>) =>
    api.get("/analytics/stock-movements", { params }),
  // Role-aware stock lists + colour-coded exports (secretaries get no prices).
  stockReport: (params?: Record<string, unknown>) =>
    api.get("/analytics/stock-report", { params }),
  stockReportExcelBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/stock-report/excel", { params, responseType: "blob" }),
  stockReportPdfBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/stock-report/pdf", { params, responseType: "blob" }),
  movementTrend: (params?: Record<string, unknown>) =>
    api.get("/analytics/movement-trend", { params }),
  recentActivity: (params?: Record<string, unknown>) =>
    api.get("/analytics/recent-activity", { params }),
  stockStatusPdfBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/stock-status/pdf", { params, responseType: "blob" }),
  stockStatusExcelBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/stock-status/export/excel", { params, responseType: "blob" }),
  customerPurchasesPdfBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/customer-purchases/pdf", { params, responseType: "blob" }),
  customerPurchasesExcelBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/customer-purchases/export/excel", { params, responseType: "blob" }),
  summaryExcelBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/export/excel", { params, responseType: "blob" }),
  summaryPdfBlob: (params?: Record<string, unknown>) =>
    api.get("/analytics/summary/pdf", { params, responseType: "blob" }),
  missingDetailsPdfBlob: (params: Record<string, unknown>) =>
    api.get("/analytics/missing-details/pdf", { params, responseType: "blob" }),
};

// ── Purchases, Suppliers & Expenses (admin / director) ──────────────────────

export const inventoryPdfBlob = (params?: Record<string, unknown>) =>
  api.get("/inventory/export/pdf", { params, responseType: "blob" });

export const payrollApi = {
  get: (period?: string) => api.get("/payroll", { params: { period } }),
  createPeriod: (period: string) => api.post("/payroll/periods", { period }),
  movePeriod: (from: string, period: string) => api.patch(`/payroll/periods/${from}`, { period }),
  markPaid: (period: string) => api.post(`/payroll/periods/${period}/paid`),
  deletePeriod: (period: string) => api.delete(`/payroll/periods/${period}`),
  resetPeriod: (period: string) => api.post(`/payroll/periods/${period}/reset`),
  finalise: (period: string) => api.post(`/payroll/periods/${period}/finalise`),
  reopen: (period: string) => api.post(`/payroll/periods/${period}/reopen`),
  addPerson: (data: unknown) => api.post("/payroll/employees", data),
  updateEntry: (id: string, data: unknown) => api.patch(`/payroll/entries/${id}`, data),
  // leaver: they have also left the company, so new payrolls skip them.
  removeEntry: (id: string, leaver = false) => api.delete(`/payroll/entries/${id}`, { params: { leaver } }),
  pdfBlob: (period: string) => api.get("/payroll/export/pdf", { params: { period }, responseType: "blob" }),
  excelBlob: (period: string) => api.get("/payroll/export/excel", { params: { period }, responseType: "blob" }),
  payslipBlob: (id: string) => api.get(`/payroll/entries/${id}/payslip`, { responseType: "blob" }),
  setTimesheet: (period: string, changes: unknown[]) => api.patch(`/payroll/periods/${period}/timesheet`, { changes }),
  clearTimesheet: (period: string, entry_id?: string) => api.delete(`/payroll/periods/${period}/timesheet`, { params: entry_id ? { entry_id } : undefined }),
  applyTimesheet: (period: string) => api.post(`/payroll/periods/${period}/timesheet/apply`),
  setTimesheetRules: (period: string, data: unknown) => api.patch(`/payroll/periods/${period}/timesheet/rules`, data),
  // entry_id: just that person's sheet.
  timesheetPdf: (period: string, entry_id?: string) => api.get("/payroll/timesheet/pdf", { params: { period, entry_id }, responseType: "blob" }),
  timesheetExcel: (period: string, entry_id?: string) => api.get("/payroll/timesheet/excel", { params: { period, entry_id }, responseType: "blob" }),
  // Loans and savings: what was taken off each person's pay, month by month.
  ledger: (kind: "loan" | "savings" | "advance") => api.get("/payroll/ledger", { params: { kind } }),
  // scope: one month ({ period: "2026-01" }) or one year ({ year: "2026" }); empty means every month.
  ledgerPdf: (kind: "loan" | "savings" | "advance", employee_id?: string, scope?: { period?: string; year?: string }) => api.get("/payroll/ledger/pdf", { params: { kind, employee_id, ...scope }, responseType: "blob" }),
  ledgerExcel: (kind: "loan" | "savings" | "advance", employee_id?: string, scope?: { period?: string; year?: string }) => api.get("/payroll/ledger/excel", { params: { kind, employee_id, ...scope }, responseType: "blob" }),
  // Welfare: the year's loans and savings together, January to December.
  welfarePdf: (year: string) => api.get("/payroll/welfare/pdf", { params: { year }, responseType: "blob" }),
  welfareExcel: (year: string) => api.get("/payroll/welfare/excel", { params: { year }, responseType: "blob" }),
};

export const purchasesApi = {
  list: (params?: Record<string, unknown>) => api.get("/purchases", { params }),
  get: (id: string) => api.get(`/purchases/${id}`),
  create: (data: unknown) => api.post("/purchases", data),
  // itemIds = only these lines arrived; the rest become a new draft (balance) order.
  receive: (id: string, itemIds?: string[]) =>
    api.post(`/purchases/${id}/receive`, itemIds ? { item_ids: itemIds } : undefined),
  goodsReceived: (params?: Record<string, unknown>) => api.get("/purchases/goods-received", { params }),
  goodsReceivedPdfBlob: (params?: Record<string, unknown>) => api.get("/purchases/goods-received/pdf", { params, responseType: "blob" }),
  goodsReceivedExcelBlob: (params?: Record<string, unknown>) => api.get("/purchases/goods-received/excel", { params, responseType: "blob" }),
  receiveDirect: (data: { product_id: string; branch_id: string; quantity: number; supplier_id?: string; note?: string }) =>
    api.post("/purchases/goods-received", data),
  cancel: (id: string) => api.post(`/purchases/${id}/cancel`),
  pdfBlob: (id: string) => api.get(`/purchases/${id}/pdf`, { responseType: "blob" }),
  excelBlob: (id: string) => api.get(`/purchases/${id}/export/excel`, { responseType: "blob" }),
};

export const suppliersApi = {
  list: (params?: Record<string, unknown>) => api.get("/suppliers", { params }),
  create: (data: unknown) => api.post("/suppliers", data),
  update: (id: string, data: unknown) => api.patch(`/suppliers/${id}`, data),
  remove: (id: string) => api.delete(`/suppliers/${id}`),
  taggedParts: (id: string) => api.get(`/suppliers/${id}/tagged-parts`),
  tagParts: (id: string, data: { codes?: string[]; product_ids?: string[] }) => api.post(`/suppliers/${id}/tag-parts`, data),
  untagPart: (id: string, productId: string) => api.delete(`/suppliers/${id}/tagged-parts/${productId}`),
  allTags: () => api.get<Record<string, string[]>>("/suppliers/tagged-parts/all"),
  taggedPartsPdfBlob: (id: string) => api.get(`/suppliers/${id}/tagged-parts/pdf`, { responseType: "blob" }),
  taggedPartsExcelBlob: (id: string) => api.get(`/suppliers/${id}/tagged-parts/export/excel`, { responseType: "blob" }),
  purchaseHistory: (id: string) => api.get(`/suppliers/${id}/purchase-history`),
  purchaseHistoryPdfBlob: (id: string) => api.get(`/suppliers/${id}/purchase-history/pdf`, { responseType: "blob" }),
  purchaseHistoryExcelBlob: (id: string) => api.get(`/suppliers/${id}/purchase-history/export/excel`, { responseType: "blob" }),
  spendSummary: () => api.get("/suppliers/analytics/spend-summary"),
};

export const expensesApi = {
  list: (params?: Record<string, unknown>) => api.get("/expenses", { params }),
  create: (data: unknown) => api.post("/expenses", data),
};

// ── Products ──────────────────────────────────────────────────────────────────

export const productsApi = {
  list: (params?: Record<string, unknown>) => api.get("/products", { params }),
  get: (slugOrId: string) => api.get(`/products/${slugOrId}`),
  categories: () => api.get("/categories"),
};

// ── Uploads ───────────────────────────────────────────────────────────────────

export const uploadsApi = {
  image: (file: File, folder: "products" | "categories" | "brands" | "avatars" | "services" = "products") => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post<{ url: string; key: string }>(
      `/uploads/image?folder=${folder}`,
      formData,
      { headers: { "Content-Type": "multipart/form-data" } }
    );
  },
};

// ── Orders ────────────────────────────────────────────────────────────────────

export const ordersApi = {
  create: (data: unknown) => api.post("/orders", data),
  list: (params?: Record<string, unknown>) => api.get("/orders", { params }),
  get: (id: string) => api.get(`/orders/${id}`),
  updateStatus: (id: string, data: unknown) =>
    api.patch(`/orders/${id}/status`, data),
};

// ── Payments ──────────────────────────────────────────────────────────────────

export const paymentsApi = {
  mpesaStk: (orderId: string, phone: string) =>
    api.post("/payments/mpesa/stk-push", null, {
      params: { order_id: orderId, phone },
    }),
  mpesaStatus: (checkoutId: string) =>
    api.get(`/payments/mpesa/status/${checkoutId}`),
  cardInitiate: (orderId: string, redirectUrl: string) =>
    api.post("/payments/card/initiate", null, {
      params: { order_id: orderId, redirect_url: redirectUrl },
    }),
  cardVerify: (transactionId: string) =>
    api.get("/payments/card/verify", {
      params: { transaction_id: transactionId },
    }),
};
// ── Loyalty ───────────────────────────────────────────────────────────────────

export const loyaltyApi = {
  account: () => api.get("/loyalty/account"),
  transactions: (page = 1) => api.get(`/loyalty/transactions?page=${page}&limit=20`),
  redeemPreview: (points: number) => api.get(`/loyalty/redeem-preview?points=${points}`),
};

// ── Favorites ─────────────────────────────────────────────────────────────────

export const favoritesApi = {
  list: () => api.get("/favorites"),
  ids: () => api.get("/favorites/ids"),
  add: (productId: string) => api.post(`/favorites/${productId}`),
  remove: (productId: string) => api.delete(`/favorites/${productId}`),
};

// ── Ratings ───────────────────────────────────────────────────────────────────

export const ratingsApi = {
  // Every rating the signed-in user has left, for hydrating star widgets.
  mine: () => api.get("/ratings/mine"),
  summary: (productId: string) => api.get(`/ratings/${productId}`),
  // PUT, not POST — rating the same product again replaces the value.
  rate: (productId: string, stars: number) =>
    api.put(`/ratings/${productId}`, { stars }),
  remove: (productId: string) => api.delete(`/ratings/${productId}`),
};
