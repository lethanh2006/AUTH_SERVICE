import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { Role } from '../../../common/enums/role.enum';
import { UpdateUserRoleDto } from './update-user-role.dto';

describe('UpdateUserRoleDto', () => {
  it.each(Object.values(Role))('chấp nhận vai trò %s', async (role) => {
    const dto = plainToInstance(UpdateUserRoleDto, { role });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('chuẩn hóa vai trò trước khi kiểm tra', async () => {
    const dto = plainToInstance(UpdateUserRoleDto, { role: '  ADMIN ' });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.role).toBe(Role.ADMIN);
  });

  it('từ chối vai trò ngoài hợp đồng', async () => {
    const dto = plainToInstance(UpdateUserRoleDto, { role: 'owner' });

    await expect(validate(dto)).resolves.toHaveLength(1);
  });
});
