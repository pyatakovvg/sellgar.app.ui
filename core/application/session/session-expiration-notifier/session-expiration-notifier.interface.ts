import type { HttpException } from '../../../http/exception/http-exception';
import type { RuntimeContextInterface } from '../../../runtime/context/runtime-context';

export interface SessionExpirationNotificationContext extends RuntimeContextInterface {
  readonly error: HttpException;
}

export abstract class SessionExpirationNotifierInterface {
  abstract notify(context: SessionExpirationNotificationContext): void | Promise<void>;
}
