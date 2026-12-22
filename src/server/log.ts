/** The part of the Fastify (pino) logger that services use. */
export interface Log {
  info(obj: object | string, msg?: string): void;
  warn(obj: object | string, msg?: string): void;
  error(obj: object | string, msg?: string): void;
}
export const silentLog: Log = { info() {}, warn() {}, error() {} };
