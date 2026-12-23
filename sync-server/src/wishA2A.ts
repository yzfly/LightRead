import { json } from './index'

// A2A 0.3 JSON-RPC, synchronous draft delivery only. Reader approval is a separate operation.
export function agentCard(origin: string) {
  return json(200, {
    name: 'LightRead 轻阅许愿箱',
    description: 'Submit a private draft using a single-use credential from LightRead settings.',
    protocolVersion: '0.3.0',
    preferredTransport: 'JSONRPC',
    url: origin + '/v1/wishes/a2a',
    version: '1.0.0',
    capabilities: { streaming: false, pushNotifications: false },
    securitySchemes: { draft: { type: 'http', scheme: 'bearer' } },
    security: [{ draft: [] }],
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [
      {
        id: 'draft',
        name: 'Draft feedback',
        description: 'Reader must review and send in LightRead.',
        tags: ['feedback'],
      },
    ],
  })
}

export function parseA2A(body: Record<string, unknown>) {
  const { id, method, jsonrpc } = body
  const error = (code: number, message: string) =>
    json(200, { jsonrpc: '2.0', id: id ?? null, error: { code, message } })
  if (jsonrpc !== '2.0' || !['string', 'number'].includes(typeof id)) return error(-32600, 'Invalid request')
  if (method !== 'message/send') return error(-32601, 'Method not found')
  const msg = (
    body.params as {
      message?: { role: string; messageId: string; kind: string; parts: { kind: string; text: string }[] }
    }
  )?.message
  if (
    msg?.kind !== 'message' ||
    msg.role !== 'user' ||
    !msg.messageId ||
    !Array.isArray(msg.parts) ||
    !msg.parts.length ||
    msg.parts.some((p) => p?.kind !== 'text' || typeof p.text !== 'string')
  )
    return error(-32602, 'Text parts required')
  const text = msg.parts
    .map((p) => p.text)
    .join('\n')
    .trim()
  if (!text || text.length > 4000 || text.includes('\0')) return error(-32602, 'Invalid length or character')
  return { id, text }
}

export function a2aResult(id: unknown, contextId: string) {
  return json(200, {
    jsonrpc: '2.0',
    id,
    result: {
      kind: 'message',
      role: 'agent',
      messageId: crypto.randomUUID(),
      contextId,
      parts: [{ kind: 'text', text: 'Draft saved. The reader must confirm in LightRead before delivery.' }],
    },
  })
}
