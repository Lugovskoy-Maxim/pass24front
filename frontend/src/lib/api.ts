/**
 * Единый HTTP-клиент к Nest API (`NEXT_PUBLIC_API_URL`, по умолчанию …/api).
 *
 * - Токен: localStorage `pass24_token` (см. getToken / request).
 * - Типы User/Pass/SiteSettings — контракт с backend DTO (snake_case у user-полей).
 * - Добавляя endpoint: метод здесь + вызов в UI + при необходимости Swagger на бэке.
 */
import {
  ApiError,
  getErrorMessage,
  messageForStatus,
  parseErrorBody,
  throwForResponse,
} from './api-errors';
import type { OfficeFeatures, OfficeCategory } from './office-services';

export {
  ApiError,
  getErrorMessage,
  getErrorStatus,
  isNetworkError,
} from './api-errors';

export const API_URL =
  process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:4000/api';
const REQUEST_TIMEOUT_MS = 30_000;

/** Системные роли; сотрудники компании часто имеют custom key (tenant_employee). */
export type SystemUserRole = 'tenant' | 'security' | 'bc_admin' | 'admin';
export type UserRole = SystemUserRole | (string & {});

export function getPassTicketUrl(passNumber: string) {
  if (typeof window === 'undefined')
    return `/ticket/${encodeURIComponent(passNumber)}`;
  return `${window.location.origin}/ticket/${encodeURIComponent(passNumber)}`;
}

export function getPushRenewalUrl() {
  return `${API_URL}/notifications/push/subscriptions/renew`;
}

export interface TenantOffice extends OfficeFeatures {
  id: string;
  propertyId: string;
  businessCenterName?: string;
  number: string;
  title?: string;
  floor: string;
  company?: string;
  availability?: string;
  officeFormat?: string;
  busyUntil?: string;
  roomStatus?: string;
  paymentStatus?: string;
  paidUntil?: string;
  workingHoursFrom?: string;
  workingHoursTo?: string;
  closedWeekdays?: number[];
}

export interface PublicBusinessCenter {
  id: string;
  name: string;
  address?: string;
  workingHoursFrom: string;
  workingHoursTo: string;
  requireCheckout?: boolean;
  closedWeekdays?: number[];
  /** yandex | google — кнопка «Построить маршрут» на билете */
  routeMapsProvider?: 'yandex' | 'google';
}

export interface ProfileChangeRequest {
  last_name: string;
  first_name: string;
  middle_name?: string;
  birth_date?: string | null;
  full_name: string;
  phone?: string;
  company?: string;
  company_short_name?: string;
  profile_type?: string;
  legal_form?: string | null;
  employee_limit?: number | null;
  requested_at: string;
}

export interface User {
  id: string;
  username?: string;
  email?: string;
  email_verified?: boolean;
  full_name: string;
  last_name?: string;
  first_name?: string;
  middle_name?: string;
  birth_date?: string;
  profile_change_request?: ProfileChangeRequest | null;
  phone?: string;
  company?: string;
  /** Логотип компании арендатора (URL или data:image) */
  company_logo?: string;
  role: UserRole;
  office?: string;
  floor?: string;
  offices?: TenantOffice[];
  /** БЦ, закреплённые за security / bc_admin */
  property_ids?: string[];
  permissions?: string[];
  enabledPassTypes?: PassType[];
  tenant_service_requests_enabled?: boolean;
  parent_tenant_id?: string;
  is_tenant_owner?: boolean;
  is_active?: boolean;
  is_blocked?: boolean;
  role_label?: string;
  pass_subject?: string | null;
  identity_status?: string;
  auth_version?: number;
  display_name?: string;
  profile_type?: 'individual' | 'company' | string;
  legal_form?: 'ip' | 'ooo' | null;
  company_short_name?: string | null;
  employee_limit?: number | null;
  employee_limit_effective?: number;
  private_data_complete?: boolean;
  private_data_revision?: number | null;
}

export interface ResidentRequisites {
  available: boolean;
  profileType?: 'individual' | 'company';
  legalForm?: 'ip' | 'ooo' | null;
  values?: Record<string, unknown>;
  revision?: number;
  editPolicy?: 'initial' | 'self_service' | 'request_only' | 'locked';
  changeRequest?: {
    status: string;
    changedFieldCodes: string[];
    createdAt?: string | null;
    reasonCode?: string;
  } | null;
}

export interface TenantEmployee {
  id: string;
  email: string;
  full_name: string;
  last_name?: string;
  first_name?: string;
  middle_name?: string;
  birth_date?: string;
  phone?: string;
  is_active: boolean;
  /** true — письмо-приглашение отправлено, пароль ещё не задан */
  invite_pending?: boolean;
  invite_expires_at?: string;
  role: string;
  role_label: string;
  created_at: string;
  pass_subject?: string | null;
  identity_status?: string;
}

export interface EmployeeRole {
  key: string;
  label: string;
  permissions: string[];
}

export interface PermissionMeta {
  key: string;
  label: string;
  group: string;
}

export interface AccessConfig {
  enabledPassTypes: PassType[];
  rolePermissions: Record<string, string[]>;
  permissions: PermissionMeta[];
  passTypeLabels: Record<PassType, string>;
  roleLabels?: Record<string, string>;
  roles: string[];
  systemRoles?: string[];
  builtinEmployeeRoles?: string[];
}

export type PassStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'active'
  | 'completed'
  | 'expired'
  | 'cancelled';
export type PassType = 'visitor' | 'parking' | 'delivery' | 'contractor';

export interface PassTimelineData {
  status: PassStatus;
  createdAt?: string;
  approvedAt?: string;
  checkedInAt?: string;
  checkedOutAt?: string;
  rejectionReason?: string;
  requireCheckout?: boolean;
}

export interface PublicPassTicket extends PassTimelineData {
  passNumber: string;
  visitorName: string;
  companyName?: string;
  companyLogo?: string;
  visitPurpose?: string;
  passType: PassType;
  vehiclePlate?: string;
  visitDate: string;
  visitTimeFrom?: string;
  visitTimeTo?: string;
  businessCenterName?: string;
  businessCenterAddress?: string;
  routeMapsProvider?: 'yandex' | 'google';
  office: string;
  floor?: string;
}

export interface Pass {
  id: string;
  passNumber: string;
  isOwner?: boolean;
  createdBy?: string;
  creatorName?: string;
  creatorCompany?: string;
  creatorPhone?: string;
  visitorName: string;
  visitorPhone?: string;
  visitorPassportSeries?: string;
  visitorPassportNumber?: string;
  visitorPassportIssuedBy?: string;
  companyName?: string;
  companyLogo?: string;
  visitPurpose?: string;
  passType: PassType;
  vehiclePlate?: string;
  vehicleModel?: string;
  visitDate: string;
  visitTimeFrom?: string;
  visitTimeTo?: string;
  propertyId?: string;
  officeId?: string;
  businessCenterName?: string;
  office: string;
  floor?: string;
  comment?: string;
  status: PassStatus;
  approvedBy?: string;
  approverName?: string;
  approvedAt?: string;
  rejectionReason?: string;
  checkedInAt?: string;
  checkedInBy?: string;
  checkerInName?: string;
  checkedOutAt?: string;
  checkedOutBy?: string;
  checkerOutName?: string;
  requireCheckout?: boolean;
  createdAt: string;
  updatedAt: string;
}

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('pass24_token');
}

function parseContentDispositionFilename(
  header: string | null,
  fallback: string,
) {
  if (!header) return fallback;
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return fallback;
    }
  }
  const plainMatch = header.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1]?.trim() || fallback;
}

export async function downloadFileResponse(
  res: Response,
  fallbackName: string,
) {
  if (!res.ok) {
    await throwForResponse(res);
  }

  const blob = await res.blob();
  if (!blob.size) {
    throw new Error('Получен пустой файл');
  }

  const filename = parseContentDispositionFilename(
    res.headers.get('Content-Disposition'),
    fallbackName,
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();

  window.setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

export async function request<T>(
  path: string,
  options: RequestInit = {},
  session?: { token: string | null },
): Promise<T> {
  const token = session ? session.token : getToken();
  const headers: Record<string, string> = {
    ...(!(options.body instanceof FormData) && {
      'Content-Type': 'application/json',
    }),
    ...(options.headers as Record<string, string>),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error('request_timeout')),
    REQUEST_TIMEOUT_MS,
  );
  const callerSignal = options.signal;
  const abortFromCaller = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) abortFromCaller();
    else
      callerSignal.addEventListener('abort', abortFromCaller, { once: true });
  }

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...options,
      headers,
      signal: controller.signal,
    });
  } catch (error) {
    if (callerSignal?.aborted) throw error;
    if (typeof window !== 'undefined' && path.startsWith('/admin/'))
      window.dispatchEvent(new Event('admin-api-error'));
    throw new ApiError(
      getErrorMessage(
        error,
        controller.signal.aborted
          ? 'Сервер отвечает слишком долго. Попробуйте ещё раз.'
          : 'Нет связи с сервером. Проверьте интернет и попробуйте снова.',
      ),
      { isNetworkError: true },
    );
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener('abort', abortFromCaller);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    if (
      res.status >= 500 &&
      typeof window !== 'undefined' &&
      path.startsWith('/admin/')
    )
      window.dispatchEvent(new Event('admin-api-error'));
    if (res.status === 401 && !session && typeof window !== 'undefined') {
      localStorage.removeItem('pass24_token');
      const path = window.location.pathname;
      if (!path.startsWith('/login') && !path.startsWith('/invite')) {
        const next =
          path && path !== '/'
            ? `?next=${encodeURIComponent(path + window.location.search)}`
            : '';
        window.location.href = `/login${next}`;
      }
    }
    await throwForResponse(res);
  }

  if (res.status === 204 || !contentType.includes('application/json')) {
    return {} as T;
  }

  const data = await res.json().catch(() => ({}));
  return data as T;
}

export const api = {
  getPushConfig: () =>
    request<{ enabled: boolean; publicKey: string | null }>(
      '/notifications/push/config',
    ),

  savePushSubscription: (subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }) =>
    request<{ subscribed: true; renewalToken: string }>(
      '/notifications/push/subscriptions',
      {
        method: 'POST',
        body: JSON.stringify(subscription),
      },
    ),

  removePushSubscription: (endpoint: string) =>
    request<{ subscribed: false }>('/notifications/push/subscriptions', {
      method: 'DELETE',
      body: JSON.stringify({ endpoint }),
    }),

  login: (login: string, password: string) =>
    request<{ user: User; token: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ login, email: login, password }),
    }),

  registerRequestCode: (data: {
    email?: string;
    phone?: string;
    verificationChannel?: 'email' | 'phone';
    password: string;
    passwordConfirm: string;
    fullName?: string;
    lastName?: string;
    firstName?: string;
    middleName?: string;
    birthDate?: string;
    company?: string;
  }) =>
    request<{
      verificationRequired: true;
      verificationChannel: 'email' | 'phone';
      message: string;
      expiresInMinutes: number;
      retryAfterSeconds?: number;
      registrationId?: string;
    }>('/auth/register/request-code', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  registerConfirm: (data: { email?: string; phone?: string; code: string }) =>
    request<{
      pendingApproval: true;
      message: string;
      user: User;
      token: string;
    }>('/auth/register/confirm', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getRegistrationStatus: (registrationId: string) =>
    request<{
      status: 'waiting' | 'confirmed' | 'expired';
      pendingApproval?: true;
      message?: string;
      user?: User;
      token?: string;
    }>(`/auth/register/status/${encodeURIComponent(registrationId)}`),

  requestPasswordReset: (data: { phone?: string; email?: string }) =>
    request<{
      recoveryChannel: 'phone' | 'email' | 'admin';
      resetToken?: string;
      message: string;
      expiresInMinutes?: number;
      retryAfterSeconds?: number;
      contact?: { phone?: string; email?: string };
    }>('/auth/password-reset/request', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getPasswordResetStatus: (resetToken: string) =>
    request<{
      status: 'waiting' | 'confirmed' | 'expired';
      message?: string;
    }>(`/auth/password-reset/status/${encodeURIComponent(resetToken)}`),

  confirmPasswordReset: (data: {
    resetToken?: string;
    email?: string;
    code?: string;
    password: string;
    passwordConfirm: string;
  }) =>
    request<{ message: string }>('/auth/password-reset/confirm', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  me: () => request<{ user: User }>('/auth/me'),

  getResidentRequisites: () =>
    request<ResidentRequisites>('/auth/profile/requisites'),

  updateResidentRequisites: (data: {
    expectedRevision: number;
    data: Record<string, unknown>;
  }) =>
    request<Record<string, unknown>>('/auth/profile/requisites', {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  getDevAccounts: () =>
    request<{
      accounts: Array<{
        label: string;
        email: string;
        password: string;
        role: UserRole;
      }>;
    }>('/auth/dev-accounts'),

  requestEmailVerification: () =>
    request<{
      message: string;
      expiresInMinutes: number;
      retryAfterSeconds?: number;
    }>('/auth/email/verify/request', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  confirmEmailVerification: (data: { code: string }) =>
    request<{ message: string; user: User }>('/auth/email/verify/confirm', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateProfile: (data: {
    lastName: string;
    firstName: string;
    middleName?: string;
    birthDate?: string | null;
    phone?: string;
    company?: string;
    companyShortName?: string;
    profileType?: 'individual' | 'company';
    legalForm?: 'ip' | 'ooo' | null;
    employeeLimit?: number | null;
  }) =>
    request<{ user: User }>('/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  updateCompanyLogo: (companyLogo: string) =>
    request<{ user: User }>('/auth/company-logo', {
      method: 'PATCH',
      body: JSON.stringify({ companyLogo }),
    }),

  cancelProfileRequest: () =>
    request<{ user: User }>('/auth/profile/request', { method: 'DELETE' }),

  getTenantEmployees: () =>
    request<{ employees: TenantEmployee[] }>('/auth/tenant/employees'),

  addTenantEmployee: (data: {
    email: string;
    lastName: string;
    firstName: string;
    middleName?: string;
    birthDate?: string;
    phone?: string;
  }) =>
    request<{ message: string; employee: TenantEmployee }>(
      '/auth/tenant/employees',
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
    ),

  resendTenantEmployeeInvite: (id: string) =>
    request<{
      message: string;
      employee: TenantEmployee;
      retryAfterSeconds?: number;
    }>(`/auth/tenant/employees/${id}/resend-invite`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getInviteInfo: (token: string) =>
    request<{
      valid: boolean;
      email?: string;
      full_name?: string;
      company?: string;
      expires_at?: string;
    }>(`/auth/invite/${encodeURIComponent(token)}`),

  acceptInvite: (data: {
    token: string;
    password: string;
    passwordConfirm: string;
  }) =>
    request<{ message: string; email?: string }>('/auth/invite/accept', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  setTenantEmployeeActive: (id: string, isActive: boolean) =>
    request<{ message: string; employee: TenantEmployee }>(
      `/auth/tenant/employees/${id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      },
    ),

  removeTenantEmployee: (id: string) =>
    request<{ message: string }>(`/auth/tenant/employees/${id}`, {
      method: 'DELETE',
    }),

  getTenantEmployeeRoles: () =>
    request<{ roles: EmployeeRole[] }>('/auth/tenant/employee-roles'),

  getPasses: (params?: {
    status?: string;
    date?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const q = new URLSearchParams();
    if (params?.status) q.set('status', params.status);
    if (params?.date) q.set('date', params.date);
    if (params?.search) q.set('search', params.search);
    if (params?.limit !== undefined) q.set('limit', String(params.limit));
    if (params?.offset !== undefined) q.set('offset', String(params.offset));
    const qs = q.toString();
    return request<{
      passes: Pass[];
      total: number;
      offset: number;
      limit: number;
      hasMore: boolean;
    }>(`/passes${qs ? `?${qs}` : ''}`);
  },

  getPassExportFilters: () =>
    request<PassExportFilters>('/passes/export-filters'),

  getPassReport: (filters: PassExportFiltersInput = {}) => {
    const qs = buildPassExportQuery(filters);
    return request<PassReportResult>(`/passes/report${qs ? `?${qs}` : ''}`);
  },

  exportPasses: async (filters: PassExportFiltersInput = {}) => {
    const qs = buildPassExportQuery(filters);
    const token = getToken();
    const datePart =
      filters.dateFrom && filters.dateTo
        ? `${filters.dateFrom}_${filters.dateTo}`
        : filters.date || new Date().toISOString().slice(0, 10);
    let res: Response;
    try {
      res = await fetch(`${API_URL}/passes/export${qs ? `?${qs}` : ''}`, {
        headers: {
          Accept: 'text/csv',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
    } catch (error) {
      throw new ApiError(
        getErrorMessage(
          error,
          'Нет связи с сервером. Проверьте интернет и попробуйте снова.',
        ),
        { isNetworkError: true },
      );
    }
    await downloadFileResponse(res, `passes-${datePart}.csv`);
  },

  getJournal: (
    date?: string,
    search?: string,
    options?: { allProperties?: boolean },
  ) => {
    const q = new URLSearchParams();
    if (date) q.set('date', date);
    if (search?.trim()) q.set('search', search.trim());
    if (options?.allProperties) q.set('all', '1');
    const qs = q.toString();
    return request<{
      date: string;
      stats: {
        total: number;
        pending: number;
        active: number;
        completed: number;
        approved: number;
      };
      passes: Pass[];
      scopedToProperties?: boolean;
    }>(`/passes/journal${qs ? `?${qs}` : ''}`);
  },

  getPass: (id: string) => request<{ pass: Pass }>(`/passes/${id}`),

  createPass: (data: {
    visitorName: string;
    visitorPhone?: string;
    companyName?: string;
    visitPurpose?: string;
    passType: PassType;
    vehiclePlate?: string;
    vehicleModel?: string;
    visitDate: string;
    visitTimeFrom?: string;
    visitTimeTo?: string;
    officeId?: string;
    office?: string;
    floor?: string;
    comment?: string;
    sendEmail?: boolean;
    recipientEmail?: string;
  }) =>
    request<{ pass: Pass; emailSent?: boolean }>('/passes', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  sendPassEmail: (passIdOrNumber: string, email: string) =>
    request<{ sent: boolean; email: string }>(
      `/passes/${encodeURIComponent(passIdOrNumber)}/send-email`,
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      },
    ),

  sendPassEmailWithStatus: async (passIdOrNumber: string, email: string) => {
    const token = getToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    try {
      const res = await fetch(
        `${API_URL}/passes/${encodeURIComponent(passIdOrNumber)}/send-email`,
        { method: 'POST', headers, body: JSON.stringify({ email }) },
      );
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? await res.json().catch(() => ({}))
        : {};

      if (res.ok) {
        return {
          ok: true as const,
          status: res.status,
          data: data as { sent: boolean; email: string },
        };
      }

      if (res.status === 401 && typeof window !== 'undefined') {
        localStorage.removeItem('pass24_token');
        const path = window.location.pathname;
        if (!path.startsWith('/login') && !path.startsWith('/invite')) {
          const next =
            path && path !== '/'
              ? `?next=${encodeURIComponent(path + window.location.search)}`
              : '';
          window.location.href = `/login${next}`;
        }
      }

      return {
        ok: false as const,
        status: res.status,
        message: messageForStatus(
          res.status,
          data as { message?: unknown; error?: unknown },
        ),
      };
    } catch (error) {
      return {
        ok: false as const,
        status: 0,
        message: getErrorMessage(error, 'Сервер недоступен'),
      };
    }
  },

  updateStatus: (id: string, status: string, rejectionReason?: string) =>
    request<{ pass: Pass }>(`/passes/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, rejectionReason }),
    }),

  checkIn: (id: string) =>
    request<{ pass: Pass }>(`/passes/${id}/check-in`, { method: 'POST' }),

  checkOut: (id: string) =>
    request<{ pass: Pass }>(`/passes/${id}/check-out`, { method: 'POST' }),

  getConfig: () => request<BcConfig>('/config'),

  getAccessConfig: () =>
    request<{
      enabledPassTypes: PassType[];
      passTypeLabels: Record<PassType, string>;
      permissions: string[];
      rolePermissions: Record<string, string[]>;
    }>('/config/access'),

  getStats: () => request<PassStats>('/passes/stats'),

  getOverdueActive: (options?: { allProperties?: boolean }) => {
    const q = new URLSearchParams();
    if (options?.allProperties) q.set('all', '1');
    const qs = q.toString();
    return request<{
      count: number;
      passes: Pass[];
      scopedToProperties?: boolean;
    }>(`/passes/overdue-active${qs ? `?${qs}` : ''}`);
  },

  lookupPass: (passNumber: string) =>
    request<{ pass: Pass }>(`/passes/lookup/${encodeURIComponent(passNumber)}`),

  getPassHistory: (params: {
    scope: 'visitor' | 'office' | 'company' | 'bc';
    visitorName?: string;
    visitorPhone?: string;
    visitorPassportSeries?: string;
    visitorPassportNumber?: string;
    officeId?: string;
    companyName?: string;
    propertyId?: string;
    dateFrom?: string;
    dateTo?: string;
    status?: string;
    passType?: PassType | '';
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const q = new URLSearchParams({ scope: params.scope });
    if (params.visitorName) q.set('visitorName', params.visitorName);
    if (params.visitorPhone) q.set('visitorPhone', params.visitorPhone);
    if (params.visitorPassportSeries)
      q.set('visitorPassportSeries', params.visitorPassportSeries);
    if (params.visitorPassportNumber)
      q.set('visitorPassportNumber', params.visitorPassportNumber);
    if (params.officeId) q.set('officeId', params.officeId);
    if (params.companyName) q.set('companyName', params.companyName);
    if (params.propertyId) q.set('propertyId', params.propertyId);
    if (params.dateFrom) q.set('dateFrom', params.dateFrom);
    if (params.dateTo) q.set('dateTo', params.dateTo);
    if (params.status) q.set('status', params.status);
    if (params.passType) q.set('passType', params.passType);
    if (params.search) q.set('search', params.search);
    if (params.limit) q.set('limit', String(params.limit));
    if (params.offset !== undefined) q.set('offset', String(params.offset));
    return request<{
      scope: string;
      total: number;
      offset?: number;
      limit?: number;
      hasMore?: boolean;
      passes: Pass[];
    }>(`/passes/history?${q.toString()}`);
  },

  updatePassVisitorData: (
    id: string,
    data: {
      visitorPassportSeries?: string;
      visitorPassportNumber?: string;
      visitorPassportIssuedBy?: string;
    },
  ) =>
    request<{ pass: Pass }>(`/passes/${id}/visitor-data`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  getPublicTicket: async (passNumber: string) => {
    let res: Response;
    try {
      res = await fetch(
        `${API_URL}/passes/public/${encodeURIComponent(passNumber)}`,
      );
    } catch (error) {
      throw new ApiError(
        getErrorMessage(
          error,
          'Нет связи с сервером. Проверьте интернет и попробуйте снова.',
        ),
        { isNetworkError: true },
      );
    }

    if (!res.ok) {
      const data = await parseErrorBody(res);
      const message =
        res.status === 404
          ? data.message || data.error || 'Пропуск не найден'
          : messageForStatus(res.status, data);
      throw new ApiError(message, { status: res.status });
    }

    const data = await res.json().catch(() => ({}));
    return data as { ticket: PublicPassTicket };
  },

  getPassTemplates: () =>
    request<{ templates: PassTemplate[] }>('/pass-templates'),

  getPassTemplate: (id: string) =>
    request<{ template: PassTemplate }>(`/pass-templates/${id}`),

  createPassTemplate: (data: CreatePassTemplateData) =>
    request<{ template: PassTemplate }>('/pass-templates', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updatePassTemplate: (id: string, data: Partial<CreatePassTemplateData>) =>
    request<{ template: PassTemplate }>(`/pass-templates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  deletePassTemplate: (id: string) =>
    request<{ ok: boolean }>(`/pass-templates/${id}`, { method: 'DELETE' }),

  syncPassTemplates: () =>
    request<{ templates: PassTemplate[]; imported: number }>(
      '/pass-templates/sync-from-passes',
      { method: 'POST' },
    ),

  admin: {
    dashboard: () => request<AdminDashboard>('/admin/dashboard'),

    getUsers: (params: UserFilters = {}) => {
      const q = new URLSearchParams();
      if (params.category) q.set('category', params.category);
      if (params.role) q.set('role', params.role);
      if (params.search) q.set('search', params.search);
      if (params.isActive) q.set('isActive', params.isActive);
      if (params.propertyId) q.set('propertyId', params.propertyId);
      if (params.officeId) q.set('officeId', params.officeId);
      const qs = q.toString();
      return request<{
        users: AdminUser[];
        total: number;
        counts: { tenants: number; staff: number };
      }>(`/admin/users${qs ? `?${qs}` : ''}`);
    },

    createUser: (data: CreateUserData) =>
      request<{ user: AdminUser }>('/admin/users', {
        method: 'POST',
        body: JSON.stringify(data),
      }),

    updateUser: (
      id: string,
      data: Partial<
        Omit<CreateUserData, 'birthDate'> & {
          birthDate: string | null;
          isActive: boolean;
          isBlocked?: boolean;
        }
      >,
    ) =>
      request<{ user: AdminUser }>(`/admin/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),

    getUserMstyleProfile: (id: string) =>
      request<{ profile: AdminMstyleProfileState }>(
        `/admin/users/${id}/mstyle-profile`,
      ),

    updateUserMstyleProfile: (
      id: string,
      data: {
        residentHoursMonthlyQuotaMin?: number;
        residentHoursMonthlyResetDay?: number;
        status?: 'active' | 'suspended' | 'closed';
        isPrimaryProfile?: boolean;
        secondaryUserIds?: string[];
        privateData?: Record<string, unknown>;
        privateDataRevision?: number;
        selfServiceEnabled?: boolean;
      },
    ) =>
      request<{ profile: AdminMstyleProfileState }>(
        `/admin/users/${id}/mstyle-profile`,
        {
          method: 'PATCH',
          body: JSON.stringify(data),
        },
      ),

    deleteUser: (id: string) =>
      request<{ message: string; id: string }>(`/admin/users/${id}`, {
        method: 'DELETE',
      }),

    getRegistrationRequests: () =>
      request<{ requests: AdminUser[]; count?: number }>(
        '/admin/registration-requests',
      ),

    approveRegistration: (id: string, officeId?: string) =>
      request<{ user: AdminUser }>(`/admin/users/${id}/registration/approve`, {
        body: JSON.stringify({ officeId }),
        method: 'POST',
      }),

    rejectRegistration: (id: string) =>
      request<{ message: string }>(`/admin/users/${id}/registration/reject`, {
        method: 'POST',
      }),

    getProfileChangeRequests: () =>
      request<{
        requests: Array<{ user: AdminUser; request: ProfileChangeRequest }>;
      }>('/admin/profile-change-requests'),

    approveProfileChange: (id: string) =>
      request<{ user: AdminUser }>(
        `/admin/users/${id}/profile-change/approve`,
        { method: 'POST' },
      ),

    rejectProfileChange: (id: string) =>
      request<{ user: AdminUser }>(`/admin/users/${id}/profile-change/reject`, {
        method: 'POST',
      }),

    getBusinessCenters: () =>
      request<{ businessCenters: BusinessCenter[] }>('/admin/business-centers'),

    createBusinessCenter: (data: {
      name: string;
      address: string;
      code?: string;
    }) =>
      request<{ businessCenter: BusinessCenter }>('/admin/business-centers', {
        method: 'POST',
        body: JSON.stringify(data),
      }),

    updateBusinessCenter: (
      id: string,
      data: {
        name?: string;
        address?: string;
        code?: string;
        passSettings?: Partial<BcPassSettings>;
      },
    ) =>
      request<{ businessCenter: BusinessCenter }>(
        `/admin/business-centers/${id}`,
        { method: 'PATCH', body: JSON.stringify(data) },
      ),

    deleteBusinessCenter: (id: string) =>
      request<{ message: string; id: string }>(
        `/admin/business-centers/${id}`,
        { method: 'DELETE' },
      ),

    seedTestData: () =>
      request<{
        message: string;
        businessCenters: number;
        offices: number;
        tenants: number;
        skipped: boolean;
      }>('/admin/seed-test-data', { method: 'POST' }),

    getAccessConfig: () => request<AccessConfig>('/admin/access-config'),

    updateAccessConfig: (
      data: Partial<
        Pick<
          AccessConfig,
          'enabledPassTypes' | 'rolePermissions' | 'roleLabels'
        >
      >,
    ) =>
      request<{ config: AccessConfig }>('/admin/access-config', {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),

    getAudit: (filters: AuditFilters = {}) => {
      const qs = buildAuditQuery(filters);
      return request<{
        entries: AuditEntry[];
        total: number;
        offset: number;
        limit: number;
      }>(`/admin/audit${qs ? `?${qs}` : ''}`);
    },

    exportAudit: async (filters: AuditFilters = {}) => {
      const qs = buildAuditQuery({ ...filters, offset: undefined });
      const token = getToken();
      const datePart =
        filters.dateFrom && filters.dateTo
          ? `${filters.dateFrom}_${filters.dateTo}`
          : new Date().toISOString().slice(0, 10);
      let res: Response;
      try {
        res = await fetch(
          `${API_URL}/admin/audit/export${qs ? `?${qs}` : ''}`,
          {
            headers: {
              Accept: 'text/csv',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
          },
        );
      } catch (error) {
        throw new ApiError(
          getErrorMessage(
            error,
            'Нет связи с сервером. Проверьте интернет и попробуйте снова.',
          ),
          { isNetworkError: true },
        );
      }
      await downloadFileResponse(res, `audit-${datePart}.csv`);
    },

    getSiteSource: () => request<SiteMysqlSettings>('/admin/site-source'),

    updateSiteSource: (
      data: Partial<SiteMysqlSettings> & { password?: string },
    ) =>
      request<{ settings: SiteMysqlSettings }>('/admin/site-source', {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),

    testSiteSource: () =>
      request<{
        ok: boolean;
        database?: string;
        tables: number;
        tableNames: string[];
      }>('/admin/site-source/test', { method: 'POST' }),

    importSiteOffices: () =>
      request<{
        source: string;
        created: number;
        updated: number;
        linked: number;
        merged: number;
        total: number;
      }>('/admin/site-source/offices/import', { method: 'POST' }),

    getSiteLinks: () =>
      request<{
        properties: SiteLinkRow[];
        offices: SiteOfficeLinkRow[];
        passProperties: Array<{
          id: string;
          name: string;
          code?: string;
          officesCount: number;
        }>;
        passOffices: Array<{
          id: string;
          number: string;
          propertyId?: string;
          externalId?: string;
          company?: string;
        }>;
        pendingChanges: boolean;
        lastCheckedAt?: string;
        lastChangedAt?: string;
        note?: string;
      }>('/admin/site-source/links'),

    confirmSiteLinks: (data: {
      properties?: Array<{ sourceCode: string; targetId: string }>;
      offices?: Array<{ externalId: string; targetId: string }>;
    }) =>
      request<{ properties: number; offices: number }>(
        '/admin/site-source/links/confirm',
        { method: 'POST', body: JSON.stringify(data) },
      ),

    confirmSuggestedLinks: (data?: {
      properties?: boolean;
      offices?: boolean;
    }) =>
      request<{ properties: number; offices: number }>(
        '/admin/site-source/links/confirm-suggested',
        { method: 'POST', body: JSON.stringify(data || {}) },
      ),

    unlinkSite: (data: { propertyId?: string; officeId?: string }) =>
      request<{ ok: boolean }>('/admin/site-source/links/unlink', {
        method: 'POST',
        body: JSON.stringify(data),
      }),

    syncLinkedOffices: () =>
      request<{ updated: number; skipped: number; total: number }>(
        '/admin/site-source/offices/sync-linked',
        { method: 'POST' },
      ),

    pushOfficeToMysql: (
      id: string,
      data?: {
        number?: string;
        floor?: string;
        areaSqm?: number;
        company?: string;
        availability?: string;
      },
    ) =>
      request<{ ok: boolean; externalId?: string; postId?: string }>(
        `/admin/site-source/offices/${id}/push`,
        { method: 'POST', body: JSON.stringify(data || {}) },
      ),

    checkSiteSource: () =>
      request<{
        fingerprint: string;
        changed: boolean;
        pendingChanges: boolean;
        lastCheckedAt?: string;
        lastChangedAt?: string;
        rooms: { n: number; maxId: number; maxMod: string };
        tickets: { n: number; maxId: number };
        autoApplied: boolean;
      }>('/admin/site-source/check'),

    getSiteTickets: () =>
      request<{
        stub: boolean;
        note?: string;
        table?: string;
        fields?: string[];
        items: Array<{
          id?: unknown;
          status?: unknown;
          title?: unknown;
          office?: unknown;
          created?: unknown;
          raw: Record<string, unknown>;
        }>;
      }>('/admin/site-source/tickets'),

    getSiteTicket: (id: string) =>
      request<{
        ticket: { id?: unknown; raw: Record<string, unknown> };
        messages: Record<string, unknown>[];
        stub: boolean;
        note?: string;
      }>(`/admin/site-source/tickets/${encodeURIComponent(id)}`),

    addSiteTicketMessage: (id: string, body: string) =>
      request<{
        stub: boolean;
        stored: boolean;
        note?: string;
        draft?: unknown;
      }>(`/admin/site-source/tickets/${encodeURIComponent(id)}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      }),

    getIntegrationCatalog: () =>
      request<{
        meta: {
          title: string;
          privateBase: string;
          tokenUrl: string;
          schemaVersion: string;
          count: number;
          groups: string[];
          mockResponsesEnabled: boolean;
          mockResponsesOverridden: boolean;
          mockResponsesEnvironmentDefault: boolean;
          manualTesting: {
            enabled: boolean;
            deliveryEmail: string;
            expiresAt: string | null;
          };
        };
        endpoints: IntegrationEndpoint[];
        manualTestProfiles: ManualTestProfile[];
      }>('/admin/integration/catalog'),

    updateIntegrationMockMode: (mockResponsesEnabled: boolean) =>
      request<{ mockResponsesEnabled: boolean }>(
        '/admin/integration/mock-mode',
        {
          method: 'PATCH',
          body: JSON.stringify({ mockResponsesEnabled }),
        },
      ),

    updateIntegrationManualTesting: (data: {
      enabled: boolean;
      deliveryEmail: string;
      expiresInHours?: number;
    }) =>
      request<{
        settings: {
          enabled: boolean;
          deliveryEmail: string;
          expiresAt: string | null;
        };
      }>('/admin/integration/manual-testing', {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),

    prepareIntegrationManualTesting: () =>
      request<{
        prepared: Array<{
          key: string;
          title: string;
          profileId: string;
          subject: string;
          employees: number;
        }>;
        mstyle: {
          principals: number;
          resetActivity: boolean;
          removedBookings: number;
          removedRequests: number;
        };
      }>('/admin/integration/manual-testing/prepare', { method: 'POST' }),

    resetIntegrationManualTesting: () =>
      request<{
        prepared: Array<{
          key: string;
          title: string;
          profileId: string;
          subject: string;
          employees: number;
        }>;
        mstyle: {
          principals: number;
          resetActivity: boolean;
          removedBookings: number;
          removedRequests: number;
        };
      }>('/admin/integration/manual-testing/reset', { method: 'POST' }),

    getSiteSettings: () =>
      request<{ settings: SiteSettings }>('/admin/site-settings'),

    updateSiteSettings: (data: Partial<SiteSettings>) =>
      request<{ settings: SiteSettings }>('/admin/site-settings', {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),

    getOffices: () => request<{ offices: Office[] }>('/admin/offices'),

    exportOffices: async () => {
      const token = getToken();
      const datePart = new Date().toISOString().slice(0, 10);
      let res: Response;
      try {
        res = await fetch(`${API_URL}/admin/offices/export`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
      } catch (error) {
        throw new ApiError(
          getErrorMessage(
            error,
            'Нет связи с сервером. Проверьте интернет и попробуйте снова.',
          ),
          { isNetworkError: true },
        );
      }
      await downloadFileResponse(res, `offices-${datePart}.csv`);
    },

    importOffices: (csv: string) =>
      request<{ created: number; skipped: number; errors: string[] }>(
        '/admin/offices/import',
        {
          method: 'POST',
          body: JSON.stringify({ csv }),
        },
      ),

    createOffice: (data: CreateOfficeData) =>
      request<{ office: Office }>('/admin/offices', {
        method: 'POST',
        body: JSON.stringify(data),
      }),

    updateOffice: (
      id: string,
      data: Partial<CreateOfficeData & { isActive: boolean }>,
    ) =>
      request<{ office: Office }>(`/admin/offices/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),

    deleteOffice: (id: string) =>
      request<{
        message: string;
        id: string;
        passesKept?: number;
        templatesRemoved?: number;
      }>(`/admin/offices/${id}`, {
        method: 'DELETE',
      }),

    getDailyReport: (date?: string) =>
      request<DailyReport>(
        `/admin/reports/daily${date ? `?date=${date}` : ''}`,
      ),
  },
};

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

export interface HelpGuideSection {
  id: string;
  title: string;
  steps?: string[];
  paragraphs?: string[];
}

export interface SiteLinkRow {
  sourceCode: string;
  sourceName: string;
  status: 'linked' | 'suggested' | 'unmatched';
  linkedId?: string;
  linkedName?: string;
  suggestedId?: string;
  suggestedName?: string;
}

export interface SiteOfficeLinkRow {
  externalId: string;
  number: string;
  floor?: string;
  areaSqm?: number;
  company?: string;
  propertyName?: string;
  propertyCode?: string;
  status: 'linked' | 'suggested' | 'unmatched';
  linkedId?: string;
  linkedNumber?: string;
  suggestedId?: string;
  suggestedNumber?: string;
}

export interface IntegrationEndpoint {
  id: string;
  group: string;
  milestone: 'M0' | 'M1' | 'M2';
  title: string;
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  headers: Record<string, string>;
  request?: unknown;
  requestForm?: string;
  success: {
    status: number;
    label: string;
    body: unknown;
    contentType?: string;
  };
  errors: Array<{
    status: number;
    label: string;
    body: unknown;
    contentType?: string;
  }>;
}

export interface ManualTestIdentity {
  key: string;
  title: string;
  fullName: string;
  email: string;
  phone: string;
  role: 'owner' | 'employee';
}

export interface ManualTestProfile {
  key: string;
  title: string;
  type: 'company' | 'individual';
  legalForm: 'ooo' | 'ip' | null;
  companyShortName: string | null;
  employeeLimit: number | null;
  owner: ManualTestIdentity;
  employees: ManualTestIdentity[];
  employeeCandidates: ManualTestIdentity[];
  scenario: {
    description: string;
    balanceMinutes: number;
    employeeBalanceMinutes: number;
    accrualOffsetDays: number | null;
    expiresOffsetDays: number | null;
    office: {
      externalId: string;
      resourceId: string;
      label: string;
      validFromOffsetDays: number;
      validUntilOffsetDays: number;
    } | null;
    expected: string[];
  };
  privateData: Record<string, unknown>;
}

export interface SiteMysqlSettings {
  enabled: boolean;
  host: string;
  port: number;
  database: string;
  user: string;
  hasPassword: boolean;
  writeEnabled?: boolean;
  autoSyncEnabled?: boolean;
  autoSyncIntervalSec?: number;
  autoSyncSchedule?: 'daily' | 'interval';
  autoSyncTime?: string;
  nextCheckAt?: string;
  lastSyncAt?: string;
  lastSyncResult?: { updated: number; skipped: number; total: number };
  lastSyncError?: string;
  history?: { at: string; status: string }[];
  autoApply?: boolean;
  lastCheckedAt?: string;
  lastChangedAt?: string;
  pendingChanges?: boolean;
  tablePrefix: string;
  roomPostType: string;
  roomNumberMeta: string;
  floorMeta: string;
  areaMeta: string;
  badgeMeta: string;
  availabilityMeta: string;
  officeFormatMeta: string;
  companyMeta: string;
  roomStatusMeta: string;
  businessCenterTaxonomy: string;
  roomTypeTaxonomy: string;
  serviceRequestsTable: string;
  serviceRequestMessagesTable: string;
  servicesTable: string;
}

export interface SiteSettings {
  siteName: string;
  /** Версия сайта (v.DDMMYY). Пусто — дата сборки фронта. */
  appVersion?: string;
  siteIcon: string;
  siteIconLight: string;
  siteIconDark: string;
  siteTagline: string;
  sitePhone: string;
  siteEmail: string;
  brandMarkType: 'image' | 'text';
  brandMarkText: string;
  brandShowName: boolean;
  brandNameBeforeMark: boolean;
  uiIconSelectChevron: string;
  themePrimary: string;
  themePrimaryHover: string;
  uiLabels?: Record<string, unknown>;
  smsRegistrationEnabled?: boolean;
  smsRegistrationDisabledMessage?: string;
  smsRegistrationCodeText?: string;
  /** Запрещённые email-домены при регистрации (из админки). */
  blockedEmailDomains?: string[];
  /** Email для уведомлений о новых заявках (ручной список). */
  registrationNotifyEmails?: string[];
  /** Staff user ids для уведомлений. */
  registrationNotifyUserIds?: string[];
  /** Показывать плавающую кнопку «Помощь». */
  helpButtonEnabled?: boolean;
  tenantServiceRequestsEnabled?: boolean;
  faqItems?: FaqItem[];
  helpGuideSections?: HelpGuideSection[];
}

export interface BcConfig extends SiteSettings {
  businessCenterName: string;
  businessCenters: PublicBusinessCenter[];
  contactPhone: string;
  contactEmail: string;
  receptionFloor: string;
  /** true только если backend не в production — тестовые кнопки/сиды. */
  devMode?: boolean;
}

export interface PassExportOfficeOption {
  id: string;
  propertyId?: string;
  number: string;
  businessCenterName?: string;
  company?: string;
}

export interface PassExportTenantOption {
  id: string;
  company: string;
  email?: string;
}

export interface PassExportFilters {
  scope: 'own' | 'all';
  businessCenters: Array<{ id: string; name: string }>;
  offices: PassExportOfficeOption[];
  tenants: PassExportTenantOption[];
}

export interface PassExportFiltersInput {
  status?: string;
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  passType?: PassType | '';
  propertyId?: string;
  officeId?: string;
  tenantId?: string;
  /** Точное имя компании — для истории/выгрузки по компании */
  companyName?: string;
  offset?: number;
  limit?: number;
}

export interface PassReportResult {
  passes: Pass[];
  total: number;
  offset: number;
  limit: number;
  dateFrom?: string;
  dateTo?: string;
}

function buildPassExportQuery(filters: PassExportFiltersInput = {}) {
  const q = new URLSearchParams();
  if (filters.status) q.set('status', filters.status);
  if (filters.date) q.set('date', filters.date);
  if (filters.dateFrom) q.set('dateFrom', filters.dateFrom);
  if (filters.dateTo) q.set('dateTo', filters.dateTo);
  if (filters.search) q.set('search', filters.search);
  if (filters.passType) q.set('passType', filters.passType);
  if (filters.propertyId) q.set('propertyId', filters.propertyId);
  if (filters.officeId) q.set('officeId', filters.officeId);
  if (filters.tenantId) q.set('tenantId', filters.tenantId);
  if (filters.companyName) q.set('companyName', filters.companyName);
  if (filters.offset !== undefined) q.set('offset', String(filters.offset));
  if (filters.limit !== undefined) q.set('limit', String(filters.limit));
  return q.toString();
}

export interface PassStats {
  today: string;
  todayCount: number;
  weekCount: number;
  byStatus: Record<string, number>;
  todayByType: Record<string, number>;
}

export interface Office {
  category?: OfficeCategory | null;
  id: string;
  propertyId: string;
  businessCenterName?: string;
  number: string;
  title?: string;
  floor?: string;
  areaSqm?: number;
  company?: string;
  availability?: string;
  officeFormat?: string;
  busyUntil?: string;
  roomStatus?: string;
  paymentStatus?: string;
  paidUntil?: string;
  tenantId?: string;
  tenantIds?: string[];
  tenantName?: string;
  tenants?: Array<{ id: string; name: string; company?: string }>;
  isActive: boolean;
  externalId?: string;
  createdAt: string;
}

export interface CreateOfficeData {
  propertyId: string;
  number: string;
  floor?: string;
  areaSqm?: number;
  company?: string;
  tenantId?: string;
  tenantIds?: string[];
  isActive?: boolean;
  externalId?: string;
}

export interface DailyReport {
  date: string;
  summary: Array<{
    pass_type: string;
    status: string;
    office: string;
    floor?: string;
    company_name?: string;
    c: number;
  }>;
  visitors: Array<{
    visitor_name: string;
    company_name?: string;
    office: string;
    floor?: string;
    pass_type: string;
    status: string;
    visit_time_from?: string;
    pass_number: string;
  }>;
}

export type UserCategory = 'tenants' | 'staff';

export interface UserFilters {
  category?: UserCategory;
  role?: string;
  search?: string;
  isActive?: '' | 'true' | 'false';
  propertyId?: string;
  officeId?: string;
}

export interface AdminMstyleProfileState {
  exists: boolean;
  profileId: string | null;
  status: 'draft' | 'active' | 'suspended' | 'closed' | 'deleted' | null;
  residentHoursMonthlyQuotaMin: number;
  residentHoursMonthlyResetDay: number;
  resourceRole: 'standalone' | 'primary' | 'secondary';
  resourceOwnerProfileId: string | null;
  resourceOwnerUserId: string | null;
  secondaryUserIds: string[];
  privateData: Record<string, unknown>;
  privateDataRevision: number;
  editPolicy: 'initial' | 'self_service' | 'request_only' | 'locked';
}

export interface AdminUser {
  id: string;
  email: string;
  username?: string;
  emailVerified?: boolean;
  lastLoginAt?: string;
  fullName: string;
  lastName?: string;
  firstName?: string;
  middleName?: string;
  birthDate?: string;
  phone?: string;
  company?: string;
  companyLogo?: string;
  role: UserRole;
  office?: string;
  floor?: string;
  isActive: boolean;
  /** Сотрудник компании ещё не принял приглашение */
  invitePending?: boolean;
  inviteExpiresAt?: string;
  /** Owner компании-арендатора */
  isTenantOwner?: boolean;
  /** Id владельца, если это сотрудник компании */
  parentTenantId?: string;
  parentTenantName?: string;
  profileChangeRequest?: ProfileChangeRequest | null;
  createdAt: string;
  passesCount?: number;
  offices?: TenantOffice[];
  businessCenters?: { id: string; name: string }[];
  propertyIds?: string[];
  /** Сотрудники компании (только у владельца на вкладке «Арендаторы») */
  employees?: AdminUser[];
  employeesCount?: number;
  isBlocked?: boolean;
  passSubject?: string | null;
  identityStatus?: string;
  authVersion?: number;
  displayName?: string;
  profileType?: 'individual' | 'company' | string;
  legalForm?: 'ip' | 'ooo' | null;
  companyShortName?: string | null;
  employeeLimit?: number | null;
  employeeLimitEffective?: number;
  privateDataComplete?: boolean;
  privateDataRevision?: number | null;
}

export interface CreateUserData {
  email: string;
  password: string;
  username?: string;
  displayName?: string;
  emailVerified?: boolean;
  privateDataComplete?: boolean;
  fullName?: string;
  lastName?: string;
  firstName?: string;
  middleName?: string;
  birthDate?: string;
  phone?: string;
  company?: string;
  companyLogo?: string;
  role: UserRole;
  office?: string;
  floor?: string;
  officeIds?: string[];
  propertyIds?: string[];
  profileType?: 'individual' | 'company';
  legalForm?: 'ip' | 'ooo' | null;
  companyShortName?: string;
  employeeLimit?: number | null;
}

export function officeDisplayName(office: {
  title?: string;
  number: string;
}): string {
  const title = office.title?.trim();
  if (title && title !== office.number) return title;
  return `оф. ${office.number}`;
}

export function formatTenantOffices(offices?: TenantOffice[]): string {
  if (!offices?.length) return '';
  return offices
    .map((o) => {
      const name = officeDisplayName(o);
      return `${o.businessCenterName ? `${o.businessCenterName}: ` : ''}${name}${o.floor ? ` (${o.floor} эт.)` : ''}`;
    })
    .join(' · ');
}

export function officeTenantIds(office: {
  tenantId?: string;
  tenantIds?: string[];
}): string[] {
  if (office.tenantIds?.length) return office.tenantIds;
  return office.tenantId ? [office.tenantId] : [];
}

export function formatOfficeTenants(office: {
  tenantName?: string;
  tenants?: Array<{ id: string; name: string; company?: string }>;
}): string {
  if (office.tenants?.length) {
    return office.tenants
      .map((t) => (t.company ? `${t.name} (${t.company})` : t.name))
      .join(', ');
  }
  return office.tenantName || '';
}

export function officePaymentLabel(status?: string | null): string {
  if (status === 'overdue') return 'Просрочена оплата';
  if (status === 'unpaid') return 'Не оплачен';
  if (status === 'paid') return 'Оплачен';
  return '';
}

export function officeAvailabilityLabel(status?: string | null): string {
  if (status === 'busy') return 'Занят на сайте';
  if (status === 'free') return 'Свободен на сайте';
  return '';
}

export function officeRoomStatusLabel(status?: string | null): string {
  if (status === 'leased') return 'В аренде';
  if (status === 'available') return 'К аренде';
  return status || '';
}

export function officeFormatLabel(format?: string | null): string {
  if (
    [
      'standard_plus',
      'standard+',
      'standard +',
      'standard-plus',
      'standart_plus',
    ].includes(format || '')
  )
    return 'Стандарт+';
  if (format === 'vip') return 'VIP';
  if (format === 'design') return 'Дизайн';
  if (format === 'standard') return 'Стандарт';
  return format || '';
}

export function formatOfficeDate(raw?: string | null): string {
  if (!raw) return '';
  const match = String(raw).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return raw;
  return `${match[3]}.${match[2]}.${match[1]}`;
}

export interface PassTemplate {
  id: string;
  name: string;
  source: 'manual' | 'from_pass';
  sourcePassId?: string;
  visitorName: string;
  visitorPhone?: string;
  companyName?: string;
  visitPurpose?: string;
  passType: PassType;
  vehiclePlate?: string;
  vehicleModel?: string;
  visitTimeFrom?: string;
  visitTimeTo?: string;
  officeId?: string;
  businessCenterName?: string;
  office?: string;
  floor?: string;
  comment?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePassTemplateData {
  name: string;
  visitorName: string;
  visitorPhone?: string;
  companyName?: string;
  visitPurpose?: string;
  passType: PassType;
  vehiclePlate?: string;
  vehicleModel?: string;
  visitTimeFrom?: string;
  visitTimeTo?: string;
  officeId?: string;
  office?: string;
  floor?: string;
  comment?: string;
}

export interface BcPassSettings {
  auto_approve_delivery: string;
  working_hours_from: string;
  working_hours_to: string;
  contact_phone: string;
  contact_email: string;
  reception_floor: string;
  require_checkout: string;
  closed_weekdays: string;
  /** yandex | google — кнопка маршрута на билете; адрес из поля address БЦ */
  route_maps_provider: string;
}

export const DEFAULT_BC_PASS_SETTINGS: BcPassSettings = {
  auto_approve_delivery: 'false',
  working_hours_from: '08:00',
  working_hours_to: '20:00',
  contact_phone: '+7 (495) 000-00-00',
  contact_email: 'reception@pass24.local',
  reception_floor: '1',
  require_checkout: 'true',
  closed_weekdays: '',
  route_maps_provider: 'yandex',
};

/**
 * Ссылка на построение маршрута к адресу БЦ.
 * Форматы подобраны так, чтобы открывались и на desktop, и в мобильных браузерах / PWA
 * (в т.ч. через приложения карт, если установлены).
 */
export function buildMapsRouteUrl(
  address: string,
  provider: 'yandex' | 'google' | string = 'yandex',
): string {
  const trimmed = address.trim();
  if (!trimmed) return '';
  const q = encodeURIComponent(trimmed);

  if (provider === 'google') {
    // destination + travelmode — надёжно открывает маршрут на iOS/Android
    return `https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=driving`;
  }

  // Яндекс.Карты: rtext=~адрес (пустое «откуда» = текущее местоположение).
  // mode=routes + z — лучше отрабатывает в мобильном WebView, чем только rtext.
  return `https://yandex.ru/maps/?mode=routes&rtext=~${q}&rtt=auto`;
}

/** Открыть маршрут: на мобильных target=_blank часто ломается в PWA/WebView. */
export function openMapsRoute(url: string): void {
  if (!url || typeof window === 'undefined') return;
  const ua = navigator.userAgent || '';
  const isMobile =
    /Android|iPhone|iPad|iPod|Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(
      ua,
    ) ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(max-width: 768px)').matches;

  if (isMobile) {
    // same-tab navigation надёжнее открывает приложение карт
    window.location.assign(url);
    return;
  }

  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (!win) {
    window.location.assign(url);
  }
}

export interface BusinessCenter {
  id: string;
  name: string;
  address?: string;
  /** Ключ сайта: tf-business-center:12 */
  code?: string;
  officesCount: number;
  totalAreaSqm?: number;
  isActive: boolean;
  createdAt: string;
  passSettings?: BcPassSettings;
}

export interface AuditEntry {
  id: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  action: string;
  entityType: string;
  entityId?: string;
  entityLabel?: string;
  details?: Record<string, unknown>;
  createdAt: string;
}

export function formatAuditEntity(entry: AuditEntry): string {
  if (entry.entityLabel) return entry.entityLabel;

  const type = AUDIT_ENTITY_LABELS[entry.entityType] || entry.entityType;
  const d = entry.details || {};

  if (entry.entityType === 'pass') {
    const passNumber = d.passNumber as string | undefined;
    const visitorName = d.visitorName as string | undefined;
    if (passNumber && visitorName)
      return `${type} ${passNumber} · ${visitorName}`;
    if (passNumber) return `${type} ${passNumber}`;
  }
  if (entry.entityType === 'user') {
    const fullName = d.fullName as string | undefined;
    const email = d.email as string | undefined;
    if (fullName) return `${type}: ${fullName}`;
    if (email) return `${type}: ${email}`;
  }

  return type;
}

export interface AuditFilters {
  offset?: number;
  dateFrom?: string;
  dateTo?: string;
  action?: string;
  entityType?: string;
  search?: string;
}

function buildAuditQuery(filters: AuditFilters = {}) {
  const q = new URLSearchParams();
  if (filters.offset !== undefined) q.set('offset', String(filters.offset));
  if (filters.dateFrom) q.set('dateFrom', filters.dateFrom);
  if (filters.dateTo) q.set('dateTo', filters.dateTo);
  if (filters.action) q.set('action', filters.action);
  if (filters.entityType) q.set('entityType', filters.entityType);
  if (filters.search) q.set('search', filters.search);
  return q.toString();
}

export interface AdminDashboard {
  stats: {
    users: { total: number; byRole: Record<string, number> };
    passes: {
      total: number;
      today: number;
      week: number;
      byStatus: Record<string, number>;
    };
    businessCenters: number;
    profilePending?: number;
    registrationPending?: number;
    unassigned?: { id: string; name: string }[];
  };
  recentActivity: AuditEntry[];
  businessCenterNames: string[];
  officesCount?: number;
}

export const STATUS_LABELS: Record<PassStatus, string> = {
  pending: 'На рассмотрении',
  approved: 'Одобрен',
  rejected: 'Отклонён',
  active: 'В здании',
  completed: 'Покинул БЦ',
  expired: 'Истёк',
  cancelled: 'Отменён',
};

export const TYPE_LABELS: Record<PassType, string> = {
  visitor: 'Посетитель',
  parking: 'Парковка',
  delivery: 'Доставка',
  contractor: 'Подрядчик',
};

export const ROLE_LABELS: Record<SystemUserRole, string> = {
  tenant: 'Арендатор',
  security: 'Ресепшн / Охрана',
  bc_admin: 'Администратор БЦ',
  admin: 'Супер-администратор',
};

const EXTRA_ROLE_LABELS: Record<string, string> = {
  tenant_employee: 'Сотрудник компании',
};

export function getRoleLabel(role: string): string {
  return ROLE_LABELS[role as SystemUserRole] || EXTRA_ROLE_LABELS[role] || role;
}

export const AUDIT_LABELS: Record<string, string> = {
  'office.price_saved': 'Изменение тарифов',
  'pass.create': 'Создание пропуска',
  'pass.approved': 'Одобрение',
  'pass.rejected': 'Отклонение',
  'pass.cancelled': 'Отмена',
  'pass.check_in': 'Вход в БЦ',
  'pass.check_out': 'Выход из БЦ',
  'pass.expired': 'Истечение пропуска',
  'user.create': 'Создание пользователя',
  'user.update': 'Изменение пользователя',
  'user.registration_request': 'Заявка на регистрацию',
  'profile.change_request': 'Заявка на изменение профиля',
  'profile.change_approved': 'Изменения профиля подтверждены',
  'profile.change_rejected': 'Изменения профиля отклонены',
  'user.registration_approved': 'Подтверждение регистрации',
  'user.registration_rejected': 'Отклонение регистрации',
  'settings.update': 'Изменение настроек',
  'office.create': 'Добавление офиса',
  'office.update': 'Изменение офиса',
  'office.delete': 'Удаление офиса',
  'bc.create': 'Создание БЦ',
  'bc.update': 'Изменение БЦ',
  'bc.delete': 'Удаление БЦ',
  'permissions.update': 'Изменение прав доступа',
  'site_settings.update': 'Изменение настроек сайта',
};

export const AUDIT_ENTITY_LABELS: Record<string, string> = {
  pass: 'Пропуск',
  user: 'Пользователь',
  office: 'Офис',
  business_center: 'Бизнес-центр',
  property: 'Бизнес-центр',
  access_config: 'Права доступа',
  app_settings: 'Настройки сайта',
};
