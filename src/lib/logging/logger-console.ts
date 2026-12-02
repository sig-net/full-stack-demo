import type { LogFields, Logger } from '@/lib/logging/logger'

/** A {@link Logger} that writes each line to the console method of its level, for the page. */
export class ConsoleLogger implements Logger {
  private readonly sink: Pick<Console, 'debug' | 'info' | 'warn' | 'error'>
  private readonly bound: LogFields

  constructor(sink: Pick<Console, 'debug' | 'info' | 'warn' | 'error'>, bound: LogFields = {}) {
    this.sink = sink
    this.bound = bound
  }

  debug(message: string, fields: LogFields = {}): void {
    this.sink.debug(message, { ...this.bound, ...fields })
  }

  info(message: string, fields: LogFields = {}): void {
    this.sink.info(message, { ...this.bound, ...fields })
  }

  warn(message: string, fields: LogFields = {}): void {
    this.sink.warn(message, { ...this.bound, ...fields })
  }

  error(message: string, fields: LogFields = {}): void {
    this.sink.error(message, { ...this.bound, ...fields })
  }

  child(fields: LogFields): ConsoleLogger {
    return new ConsoleLogger(this.sink, { ...this.bound, ...fields })
  }
}
