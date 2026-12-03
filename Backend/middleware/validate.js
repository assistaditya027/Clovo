/**
 * Validates req.body, req.query, and req.params against Zod schemas.
 * Stores parsed objects on req.validated without mutating Express 5's read-only req.query getter.
 */
export const validate = ({ body, query, params } = {}) => {
  return (req, res, next) => {
    req.validated = req.validated || {};

    const checks = [
      ['body', body, req.body],
      ['query', query, req.query],
      ['params', params, req.params],
    ];

    for (const [key, schema, value] of checks) {
      if (!schema) continue;
      const result = schema.safeParse(value);
      if (!result.success) {
        const firstIssue = result.error.issues[0];
        const path = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : '';
        return res.status(400).json({
          success: false,
          message: `${path}${firstIssue?.message || 'Validation failed'}`,
        });
      }
      req.validated[key] = result.data;
      if (key === 'body') {
        req.body = req.body && req.body.userId ? { ...result.data, userId: req.body.userId } : result.data;
      }
    }

    return next();
  };
};
