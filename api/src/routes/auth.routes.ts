import { Router } from 'express';
import * as authController from '../controllers/auth.controller';
import { registerValidator, loginValidator, refreshValidator, logoutValidator } from '../validators/auth.validator';
import { authIpRateLimit, authRateLimit, refreshRateLimit } from '../middleware/rateLimit';
import { authenticate } from '../middleware/authenticate';

const router = Router();

router.post('/register', authIpRateLimit, authRateLimit, registerValidator, authController.register);
router.post('/login', authIpRateLimit, authRateLimit, loginValidator, authController.login);
router.post('/refresh', refreshRateLimit, refreshValidator, authController.refresh);
router.post('/logout', logoutValidator, authController.logout);
router.get('/me', authenticate, authController.me);

export default router;
