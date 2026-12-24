/**
 * Stands in for Claude's service on this Mac. It takes a made-up sign-in and answers what the real Claude
 * Code asks, as a stream of the shape that service sends. Nothing leaves the machine.
 */
import http from 'node:http';

const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

/** One turn of the assistant as a stream: a tool that is used, or plain words. */
function stream(model, block) {
  const tool = block.type === 'tool_use';
  return [
    event('message_start', { message: { id: 'msg_made_up', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 1 } } }),
    event('content_block_start', { index: 0, content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' } }),
    event('content_block_delta', { index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } }),
    event('content_block_stop', { index: 0 }),
    event('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 24 } }),
    event('message_stop', {}),
  ].join('');
}

/**
 * Starts it. `answer` gets what a person or program asked, and gives the data to send back. `asked`
 * fills with every request: where it went, the sign-in it came with, the model and the words.
 */
export async function claudeService(answer) {
  const asked = [];
  const server = http.createServer(async (request, response) => {
    let text = '';
    for await (const part of request) text += part;
    const body = text.startsWith('{') ? JSON.parse(text) : {};
    const words = JSON.stringify(body.messages ?? []);
    asked.push({ at: `${request.method} ${request.url}`, signIn: request.headers.authorization ?? request.headers['x-api-key'] ?? 'none', model: body.model, words });
    if (request.method !== 'POST' || !/^\/v1\/messages(\?|$)/.test(request.url)) {
      response.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'made up' } }));
      return;
    }
    // Data in a wanted shape is asked for as a tool. The turn after it needs only a word.
    const tool = (body.tools ?? []).map((one) => one.name).find((name) => /structured/i.test(name));
    const block = tool && !words.includes('"tool_result"')
      ? { type: 'tool_use', id: 'toolu_made_up', name: tool, input: answer(words) }
      : { type: 'text', text: 'Done.' };
    if (body.stream) response.writeHead(200, { 'content-type': 'text/event-stream' }).end(stream(body.model, block));
    else {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'msg_made_up', type: 'message', role: 'assistant', model: body.model, content: [block],
        stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 12, output_tokens: 24 },
      }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, asked, close: () => { server.closeAllConnections(); server.close(); } };
}
