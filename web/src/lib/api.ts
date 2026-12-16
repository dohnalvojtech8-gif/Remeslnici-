export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1${url}`, {
    method,
    credentials: 'same-origin',
    headers: {
      'X-Requested-With': 'remeslnici',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await res.json() : null;
  if (!res.ok) {
    const err = data?.error ?? {};
    if (res.status === 401 && url.startsWith('/admin') && !url.startsWith('/admin/auth')) {
      window.dispatchEvent(new CustomEvent('admin-unauthorized'));
    }
    throw new ApiError(res.status, err.code ?? 'ERROR', err.message ?? `Chyba ${res.status}`, err.details);
  }
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body: unknown = {}) => request<T>('POST', url, body),
  put: <T>(url: string, body: unknown) => request<T>('PUT', url, body),
  patch: <T>(url: string, body: unknown) => request<T>('PATCH', url, body),
  del: <T>(url: string) => request<T>('DELETE', url),
};

/** Stažení binárního souboru (PDF, export) přes POST/GET. */
export async function download(method: 'GET' | 'POST', url: string, filename: string, body?: unknown) {
  const res = await fetch(`/api/v1${url}`, {
    method,
    credentials: 'same-origin',
    headers: { 'X-Requested-With': 'remeslnici', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error?.code ?? 'ERROR', data?.error?.message ?? 'Stažení selhalo');
  }
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'VALIDATION' && Array.isArray(e.details)) {
      return e.details.map((d: { path: string; message: string }) => `${d.path ? d.path + ': ' : ''}${d.message}`).join(' · ');
    }
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

/** Nahrání souboru (tělo požadavku = binární obsah souboru). */
export async function upload<T>(url: string, file: File | Blob, name?: string): Promise<T> {
  const res = await fetch(`/api/v1${url}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'X-Requested-With': 'remeslnici', 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(name ?? (file instanceof File ? file.name : 'soubor')) },
    body: file,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'ERROR', data?.error?.message ?? `Chyba ${res.status}`, data?.error?.details);
  return data as T;
}
