import { Transform, type TransformFnParams } from 'class-transformer';
import { IsEnum } from 'class-validator';

import { Role } from '../../../common/enums/role.enum';

export class UpdateUserRoleDto {
  @Transform(({ value }: TransformFnParams): unknown => {
    const role: unknown = value;
    return typeof role === 'string' ? role.trim().toLowerCase() : role;
  })
  @IsEnum(Role, { message: 'Vai trò không hợp lệ' })
  role!: Role;
}
