import { runWatch } from './watch.mjs';
import { CORS, handleApiRequest } from './router.mjs';

function json(status, body) {
  return {
    statusCode: status,
    headers: { 'Content-Type': 'application/json', ...CORS },
    body: JSON.stringify(body),
  };
}

function parseBody(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : event.body || '';
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

export async function handler(event, context) {
  // EventBridge Scheduler invokes the same function with { job: "watch" }.
  if (event && event.job === 'watch') {
    try {
      const result = await runWatch(event);
      console.log('watch result', event.watchId, result);
    } catch (e) {
      console.error('watch failed', event.watchId, e);
      throw e;
    }
    return { statusCode: 200, body: 'ok' };
  }

  const res = await handleApiRequest({
    method: event.httpMethod || event.requestContext?.http?.method,
    path: event.path || event.rawPath || event.requestContext?.http?.path,
    query: event.queryStringParameters || {},
    headers: event.headers || {},
    body: parseBody(event),
    watchContext: { targetArn: context && context.invokedFunctionArn },
  });

  if (!res) return json(404, { error: 'Not found' });
  if (res.status === 204) return { statusCode: 204, headers: CORS, body: '' };
  return json(res.status, res.body);
}
