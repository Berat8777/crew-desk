import { body } from 'express-validator';
import { validate } from '../middleware/validate';
import { isAcceptablePassword, PASSWORD_RULE } from '../utils/password';

export const registerValidator = [
  body('email').isEmail().withMessage('Must be a valid email').normalizeEmail(),
  body('password').custom(isAcceptablePassword).withMessage(PASSWORD_RULE),
  body('firstName').isString().trim().notEmpty().isLength({ max: 100 }).withMessage('firstName is required'),
  body('lastName').isString().trim().notEmpty().isLength({ max: 100 }).withMessage('lastName is required'),
  body('departmentId').optional({ nullable: true }).isUUID().withMessage('departmentId must be a UUID'),
  validate,
];

export const loginValidator = [
  body('email').isEmail().withMessage('Must be a valid email').normalizeEmail(),
  body('password').isString().notEmpty().withMessage('password is required'),
  validate,
];

export const refreshValidator = [
  body('refreshToken').isString().notEmpty().withMessage('refreshToken is required'),
  validate,
];

export const logoutValidator = [
  body('refreshToken').isString().notEmpty().withMessage('refreshToken is required'),
  validate,
];
