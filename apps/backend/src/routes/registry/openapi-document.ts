import { zodToJsonSchema } from 'zod-to-json-schema'

import { documentedOperation } from './openapi'

import type { DocumentedOperation } from './openapi'
import type { RouteDef } from './types'
import type { z } from 'zod'

type JsonSchema = Record<string, unknown>

function schemaName(operation: DocumentedOperation, kind: string): string {
  return `${operation.operationId.replace(/\./g, '_')}_${kind}`
}

function toJsonSchema(schema: z.ZodTypeAny, name: string): JsonSchema {
  const converted = zodToJsonSchema(schema, {
    name,
    target: 'openApi3',
    $refStrategy: 'none',
  })
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize)
    if (!value || typeof value !== 'object') return value
    const out: Record<string, unknown> = {}

    for (const [key, child] of Object.entries(value)) out[key] = normalize(child)
    if (out.exclusiveMinimum === true && typeof out.minimum === 'number') {
      out.exclusiveMinimum = out.minimum
      delete out.minimum
    } else if (out.exclusiveMinimum === false) {
      delete out.exclusiveMinimum
    }
    if (out.exclusiveMaximum === true && typeof out.maximum === 'number') {
      out.exclusiveMaximum = out.maximum
      delete out.maximum
    } else if (out.exclusiveMaximum === false) {
      delete out.exclusiveMaximum
    }

    return out
  }

  if (
    converted &&
    typeof converted === 'object' &&
    'definitions' in converted &&
    converted.definitions &&
    typeof converted.definitions === 'object' &&
    name in converted.definitions
  ) {
    return normalize(converted.definitions[name]) as JsonSchema
  }
  const { $schema: _schema, definitions: _definitions, ...rest } = converted as JsonSchema

  return normalize(rest) as JsonSchema
}

function parametersFromSchema(
  operation: DocumentedOperation,
  location: 'path' | 'query',
  schema: z.ZodTypeAny | undefined,
): JsonSchema[] {
  if (!schema) return []
  const json = toJsonSchema(schema, schemaName(operation, location))
  const properties =
    json.properties && typeof json.properties === 'object'
      ? (json.properties as Record<string, JsonSchema>)
      : {}
  const required = Array.isArray(json.required)
    ? new Set(json.required as string[])
    : new Set<string>()

  return Object.entries(properties).map(([name, propertySchema]) => ({
    name,
    in: location,
    required: location === 'path' || required.has(name),
    schema: propertySchema,
  }))
}

/** The document for the routes named in `order`; their entries give the rest. */
export function buildOpenApi(
  registry: Readonly<Record<string, RouteDef>>,
  order: readonly string[],
) {
  const paths: Record<string, Record<string, JsonSchema>> = {}

  for (const id of order) {
    const operation = documentedOperation(id, registry[id])
    const path = operation.path.replace(/:(\w+)/g, '{$1}')

    paths[path] ??= {}
    const parameters = [
      ...parametersFromSchema(operation, 'path', operation.pathSchema),
      ...parametersFromSchema(operation, 'query', operation.querySchema),
    ]
    const requestSchema = operation.requestSchema
      ? toJsonSchema(operation.requestSchema, schemaName(operation, 'request'))
      : null
    const responseSchema = toJsonSchema(operation.responseSchema, schemaName(operation, 'response'))

    paths[path][operation.method] = {
      operationId: operation.operationId,
      tags: operation.tags,
      summary: operation.summary,
      description: operation.description,
      ...(operation.auth === 'bearer' ? { security: [{ bearerAuth: [] }] } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(requestSchema
        ? {
            requestBody: {
              required: true,
              content: {
                [operation.requestContentType ?? 'application/json']: {
                  schema: requestSchema,
                },
              },
            },
          }
        : {}),
      responses: {
        200: {
          description: 'OK',
          content: {
            'application/json': {
              schema: responseSchema,
            },
          },
        },
        400: { description: 'Invalid request' },
        401: { description: 'Unauthorized' },
        404: { description: 'Not found' },
      },
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Nuphos API',
      version: '0.1.0',
      description: 'Generated from the Nuphos API operation registry.',
    },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
        },
      },
    },
    paths,
  }
}
