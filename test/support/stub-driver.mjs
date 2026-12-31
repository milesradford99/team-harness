#!/usr/bin/env node
// Stands in for the component that operates the screen: speaks MCP the way Cua Driver does, with nested parameters and
// images in the results. Only for testing the layers between it and the agent.
import { createInterface } from 'node:readline';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const point = { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 };
const click = { type: 'object', properties: { point, name: { type: 'string' } }, additionalProperties: false };
const action = { type: 'object', properties: { click }, additionalProperties: false };
const tools = [
  {
    name: 'computer',
    description: 'STUB-SCREEN',
    inputSchema: {
      type: 'object',
      properties: { view: { type: 'integer' }, actions: { type: 'array', items: action } },
      additionalProperties: false,
    },
  },
  { name: 'recording', description: 'STUB-RECORDING', inputSchema: { type: 'object', properties: {} } },
];

const results = {
  initialize: () => ({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'stub' } }),
  'tools/list': () => ({ tools }),
  'tools/call': ({ name, arguments: input }) =>
    input.view === 404
      ? { isError: true, content: [{ type: 'text', text: '视图已失效' }] }
      : {
          content: [
            { type: 'text', text: `屏幕收到 ${name} ${JSON.stringify(input)}` },
            { type: 'image', data: PIXEL, mimeType: 'image/png' },
          ],
        },
};

createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result: results[method](params) }));
  })
  .on('close', () => process.exit(0));
