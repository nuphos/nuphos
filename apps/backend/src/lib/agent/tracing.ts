// Agent tracing: OpenTelemetry instrumentation.

export { startTraceSpan } from './tracing/spans'
export { logSpanError, traced } from './tracing/traced'

export type { SpanLike } from './tracing/shared'
