import { body, param, query } from 'express-validator';
import { validate } from '../middleware/validate';
import { isValidDateOnly } from '../utils/dates';
import { LEAVE_REQUEST_STATUSES, LEAVE_REQUEST_TYPES } from '../utils/constants';

export const leaveRequestIdParamValidator = [param('id').isUUID(), validate];

const SORTABLE_FIELDS = ['startDate', 'endDate', 'status', 'type', 'createdAt', 'updatedAt'];

export const listLeaveRequestsValidator = [
  query('status').optional().isIn(LEAVE_REQUEST_STATUSES),
  query('userId').optional().isUUID(),
  query('sort').optional().isIn(SORTABLE_FIELDS),
  query('order').optional().isIn(['ASC', 'DESC', 'asc', 'desc']),
  validate,
];

export const createLeaveRequestValidator = [
  body('type').isIn(LEAVE_REQUEST_TYPES),
  body('startDate').custom(isValidDateOnly).withMessage('startDate must be a real "YYYY-MM-DD" date'),
  body('endDate').custom(isValidDateOnly).withMessage('endDate must be a real "YYYY-MM-DD" date'),
  body('reason').optional({ nullable: true }).isString().isLength({ max: 2000 }),
  validate,
];

export const reviewLeaveRequestValidator = [
  param('id').isUUID(),
  body('decision').isIn(['approve', 'reject']),
  body('reviewNote').optional({ nullable: true }).isString().isLength({ max: 2000 }),
  validate,
];

export const leaveBalanceQueryValidator = [
  query('userId').optional().isUUID(),
  query('year').optional().isInt({ min: 2000, max: 2100 }).withMessage('year must be a 4-digit year'),
  validate,
];

export const leaveCalendarQueryValidator = [
  query('from').custom(isValidDateOnly).withMessage('from must be a real "YYYY-MM-DD" date'),
  query('to').custom(isValidDateOnly).withMessage('to must be a real "YYYY-MM-DD" date'),
  query('departmentId').optional().isUUID(),
  validate,
];
