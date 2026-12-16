import type { Request } from 'express';

import type { AuthenticatedUser } from './authenticated-user.interface';

/** Request ID để nối log của mọi dòng thuộc cùng một HTTP request. */
export interface RequestContext {
  requestId: string;
}

export interface RequestWithContext extends Request {
  requestContext?: RequestContext;
  user?: AuthenticatedUser;
  route: { path?: string };
}
