import { Injectable } from '@nestjs/common';

export interface Health {
  status: 'ok';
  service: 'auth';
}

@Injectable()
export class HealthService {
  getLiveness(): Health {
    return { status: 'ok', service: 'auth' };
  }
}
