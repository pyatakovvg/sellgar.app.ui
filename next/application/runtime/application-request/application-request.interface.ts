/** Transport context of this application instance. Never part of its transfer snapshot. */
export abstract class ApplicationRequestInterface {
  abstract readonly headers: Readonly<Record<string, string>>;
  abstract readonly server: boolean;
}
