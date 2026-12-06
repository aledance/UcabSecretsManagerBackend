export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export function requireProject(req) {
  if (!req.project) {
    throw new ApiError(404, 'Proyecto no encontrado');
  }
  return req.project;
}
