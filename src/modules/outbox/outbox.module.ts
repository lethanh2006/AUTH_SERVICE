import { Module } from '@nestjs/common';

import { RabbitMQModule } from '../rabbitmq/rabbitmq.module';
import { OutboxPublisher } from './outbox.publisher';
import { OutboxRepository } from './outbox.repository';

@Module({
  imports: [RabbitMQModule],
  providers: [OutboxRepository, OutboxPublisher],
  exports: [OutboxRepository],
})
export class OutboxModule {}
