import { normalizeRole, Role } from './role.enum';

describe('normalizeRole', () => {
  it('keeps admin, ignoring case and surrounding spaces', () => {
    expect(normalizeRole('admin')).toBe(Role.ADMIN);
    expect(normalizeRole('  ADMIN ')).toBe(Role.ADMIN);
  });

  it('lowers every other or legacy role to user', () => {
    for (const role of ['user', 'manager', 'chef', '', undefined, null, 42]) {
      expect(normalizeRole(role)).toBe(Role.USER);
    }
  });
});
