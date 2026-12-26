import { body, param, query } from 'express-validator';
import { validate } from '../middleware/validate';
import { isAcceptablePassword, PASSWORD_RULE } from '../utils/password';
import { USER_ROLES, USER_STATUSES } from '../utils/constants';

export const userIdParamValidator = [param('id').isUUID(), validate];

const SORTABLE_FIELDS = ['firstName', 'lastName', 'email', 'role', 'status', 'createdAt', 'updatedAt', 'lastSeenAt'];

export const listUsersValidator = [
  query('role').optional().isIn(USER_ROLES),
  query('status').optional().isIn(USER_STATUSES),
  query('departmentId').optional().isUUID(),
  query('sort').optional().isIn(SORTABLE_FIELDS),
  query('order').optional().isIn(['ASC', 'DESC', 'asc', 'desc']),
  validate,
];

export const updateOwnProfileValidator = [
  body('firstName').optional().isString().trim().notEmpty().isLength({ max: 100 }),
  body('lastName').optional().isString().trim().notEmpty().isLength({ max: 100 }),
  body('avatarFileId').optional({ nullable: true }).isUUID(),
  validate,
];

export const changePasswordValidator = [
  body('currentPassword').isString().notEmpty(),
  body('newPassword').custom(isAcceptablePassword).withMessage(PASSWORD_RULE),
  validate,
];

export const adminCreateUserValidator = [
  body('email').isEmail().normalizeEmail(),
  body('password').custom(isAcceptablePassword).withMessage(PASSWORD_RULE),
  body('firstName').isString().trim().notEmpty().isLength({ max: 100 }),
  body('lastName').isString().trim().notEmpty().isLength({ max: 100 }),
  body('role').optional().isIn(USER_ROLES),
  body('departmentId').optional({ nullable: true }).isUUID(),
  validate,
];

export const adminUpdateUserValidator = [
  param('id').isUUID(),
  body('role').optional().isIn(USER_ROLES),
  body('status').optional().isIn(USER_STATUSES),
  body('departmentId').optional({ nullable: true }).isUUID(),
  validate,
];
