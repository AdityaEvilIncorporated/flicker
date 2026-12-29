import { callServer, ServerError } from '@flicker/dock-sdk/ui';

/** Matches the server response from `@flicker/station/customers`. Never includes a phone number. */
export interface Customer {
  readonly id: string;
  readonly name: string | null;
  readonly hasPhone: boolean;
  readonly messages: {
    readonly agreed: boolean;
    readonly since: string | null;
    readonly outletId: string | null;
  };
}

export interface CustomerSearchResult {
  readonly customers: readonly Customer[];
  readonly total: number;
  readonly next: string | null;
}

export interface AddCustomerResult extends Customer {
  readonly existing: boolean;
}

export interface CustomerSearchParams {
  readonly text?: string;
  readonly after?: string;
  readonly limit?: number;
}

export const DEFAULT_SEARCH_LIMIT = 50;

/**
 * Searches customers with POST so names and phone numbers never appear in URLs or access logs
 * (L-151).
 */
export function searchCustomers(
  params: CustomerSearchParams = {},
  signal?: AbortSignal,
): Promise<CustomerSearchResult> {
  const text = params.text?.trim();
  const body = {
    ...(text ? { text } : {}),
    ...(params.after !== undefined ? { after: params.after } : {}),
    limit: params.limit ?? DEFAULT_SEARCH_LIMIT,
  };
  return callServer<CustomerSearchResult>('/api/customers/search', {
    method: 'POST',
    body,
    ...(signal ? { signal } : {}),
  });
}

export function addCustomer(input: {
  readonly id: string;
  readonly name?: string;
  readonly phone?: string;
}): Promise<AddCustomerResult> {
  const body = {
    id: input.id,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.phone !== undefined ? { phone: input.phone } : {}),
  };
  return callServer<AddCustomerResult>('/api/customers', {
    method: 'POST',
    body,
    recordId: input.id,
  });
}

export function getCustomer(id: string, signal?: AbortSignal): Promise<Customer> {
  return callServer<Customer>(`/api/customers/${encodeURIComponent(id)}`, {
    method: 'GET',
    ...(signal ? { signal } : {}),
  });
}

/** POST because each reveal is recorded in the restaurant activity log. */
export function revealCustomerPhone(
  id: string,
  signal?: AbortSignal,
): Promise<{ readonly phone: string | null }> {
  return callServer<{ readonly phone: string | null }>(
    `/api/customers/${encodeURIComponent(id)}/phone`,
    { method: 'POST', body: {}, ...(signal ? { signal } : {}) },
  );
}

export function updateCustomer(
  id: string,
  change: { readonly name?: string | null; readonly phone?: string | null },
  recordId: string,
): Promise<Customer> {
  return callServer<Customer>(`/api/customers/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: change,
    recordId,
  });
}

export function setCustomerConsent(
  id: string,
  agreed: boolean,
  recordId: string,
): Promise<Customer> {
  return callServer<Customer>(`/api/customers/${encodeURIComponent(id)}/consent`, {
    method: 'POST',
    body: { agreed },
    recordId,
  });
}

export function deleteCustomerRecord(id: string, recordId: string): Promise<{ readonly ok: true }> {
  return callServer<{ readonly ok: true }>(`/api/customers/${encodeURIComponent(id)}/delete`, {
    method: 'POST',
    body: {},
    recordId,
  });
}

export function isOfflineError(error: unknown): boolean {
  return error instanceof ServerError && error.code === 'OFFLINE';
}

export function isForbiddenError(error: unknown): boolean {
  return error instanceof ServerError && (error.code === 'FORBIDDEN' || error.status === 403);
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof ServerError && (error.code === 'NOT_FOUND' || error.status === 404);
}

export function isConflictError(error: unknown): boolean {
  return error instanceof ServerError && (error.code === 'CONFLICT' || error.status === 409);
}

/** Safe, plain error messages that never repeat typed names or phone numbers. */
export function customerErrorMessage(error: unknown, fallback = 'Something went wrong.'): string {
  if (!(error instanceof ServerError)) return fallback;
  switch (error.code) {
    case 'OFFLINE':
      return 'No internet connection. Try again when online.';
    case 'FORBIDDEN':
      return 'Your role is not allowed to do that.';
    case 'NOT_FOUND':
      return 'This customer could not be found.';
    case 'CONFLICT':
      return 'Another customer already has this phone number.';
    case 'VALIDATION_FAILED':
      return 'Check the details and try again.';
    case 'RATE_LIMITED':
      return 'Too many requests. Wait a moment and try again.';
    default:
      return fallback;
  }
}
