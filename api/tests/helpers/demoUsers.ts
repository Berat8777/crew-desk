/**
 * Fixed accounts created by the demo seeder (src/database/seeders/20260101000100-demo-seed.js),
 * which globalSetup.ts also runs against the isolated `crew_desk_test` database.
 * Safe to log in as these — tests must not mutate their core identity fields
 * (email/password/role), only create new rows that reference them (e.g. a
 * leave request reviewed by HR). See CONTRACT.md §8.
 */
export const DEMO_PASSWORD = 'test-only-Password1';

export const DEMO_USERS = {
  admin: 'admin@crewdesk.local',
  hr: 'hr@crewdesk.local',
  dev1: 'dev1@crewdesk.local',
  dev2: 'dev2@crewdesk.local',
  sales1: 'sales1@crewdesk.local',
  employee1: 'employee1@crewdesk.local',
} as const;
