import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';

import { createJwtKey } from '../../common/config/jwt-secret';
import { OutboxModule } from '../outbox/outbox.module';
import { RabbitMQModule } from '../rabbitmq/rabbitmq.module';
import { RedisModule } from '../redis/redis.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { CredentialRepository } from './credential.repository';
import { CredentialService } from './credential.service';

@Module({
  imports: [
    // Đăng ký dịch vụ tạo & xác thực JWT
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: createJwtKey(configService.get<string>('JWT_SECRET')),
        signOptions: { expiresIn: '7d', algorithm: 'HS256' },
        verifyOptions: { algorithms: ['HS256'] },
      }),
      inject: [ConfigService],
    }),
    OutboxModule,
    RedisModule,
    RabbitMQModule,
  ],
  controllers: [AuthController],
  providers: [AuthService, CredentialRepository, CredentialService],
  exports: [AuthService],
})
export class AuthModule {}
