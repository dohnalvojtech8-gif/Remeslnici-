export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (code: string, msg: string, details?: unknown) => new HttpError(400, code, msg, details);
export const unauthorized = (msg = 'Nepřihlášen') => new HttpError(401, 'UNAUTHORIZED', msg);
export const forbidden = (code = 'FORBIDDEN', msg = 'Přístup odepřen') => new HttpError(403, code, msg);
export const notFound = (msg = 'Nenalezeno') => new HttpError(404, 'NOT_FOUND', msg);
export const conflict = (code: string, msg: string) => new HttpError(409, code, msg);
