import express from 'express';
import { subscribe, unsubscribe } from '../controllers/newsletterController.js';
import { optionalAuth } from '../middleware/auth.js';
import { newsletterLimiter } from '../middleware/security.js';
import { validate } from '../middleware/validate.js';
import {
  newsletterSubscribeSchema,
  newsletterUnsubscribeSchema,
} from '../validation/schemas.js';

const newsletterRouter = express.Router();

newsletterRouter.post(
  '/subscribe',
  newsletterLimiter,
  validate({ body: newsletterSubscribeSchema }),
  subscribe,
);
newsletterRouter.post(
  '/unsubscribe',
  newsletterLimiter,
  optionalAuth,
  validate({ body: newsletterUnsubscribeSchema }),
  unsubscribe,
);

export default newsletterRouter;
