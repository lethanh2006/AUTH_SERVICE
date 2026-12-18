import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'credentials' })
@Check('credentials_role_check', "role IN ('admin', 'user')")
export class CredentialEntity {
  /** ObjectId 24 ký tự hex: id tài khoản được dùng làm userId ở mọi service khác. */
  @PrimaryColumn('text')
  id!: string;

  @Column({ type: 'text', unique: true })
  email!: string;

  @Column({ name: 'password_hash', type: 'text' })
  passwordHash!: string;

  @Column({ name: 'sync_version', type: 'integer', default: 0 })
  syncVersion!: number;

  /** Chỉ dùng khi tạo read model; username hiện tại vẫn thuộc User Service. */
  @Column({ name: 'sync_username', type: 'text', nullable: true })
  syncUsername!: string | null;

  @Column({ type: 'text', default: 'user' })
  role!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
