import { Controller, Get } from '@nestjs/common';

import { HealthService } from './health.service';

/** Healthcheck cho Compose: `/health` và `/health/live` báo process còn sống. */
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get(['', 'live'])
  getLiveness() {
    return this.healthService.getLiveness();
  }
}
