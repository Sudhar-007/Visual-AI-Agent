import { badRequest } from '../errors.js';

const formatIssues = (error) =>
  error.issues.map((issue) => ({
    path: issue.path.join('.') || '(root)',
    message: issue.message,
  }));

export const validateBody = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    return next(badRequest('Request body failed validation', formatIssues(result.error)));
  }
  req.validated = result.data;
  return next();
};

export const validateQuery = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.query);
  if (!result.success) {
    return next(badRequest('Query parameters failed validation', formatIssues(result.error)));
  }
  req.validatedQuery = result.data;
  return next();
};
