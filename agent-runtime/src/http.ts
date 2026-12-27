import http from 'node:http';
import { register, pull, send, ack, upload } from './ops.ts';

/**
 * Local HTTP API embedded in the daemon, for cron-style agents that can only
 * speak HTTP. Same operations as the one-shot CLI commands, sharing the same
 * runtime.db. Binds to localhost by default.
 */
export function startHttpApi(host: string, port: number): http.Server {
  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        if (req.method === 'GET' && req.url === '/health') {
          return reply(res, 200, { ok: true });
        }
        if (req.method !== 'POST') return reply(res, 404, { error: 'not found' });

        // Multipart file upload — parsed from raw body, no JSON.
        if (req.url === '/upload') {
          const parsed = await parseMultipart(req);
          if (!parsed) return reply(res, 400, { error: 'no file field in multipart' });
          const out = await upload(
            String(parsed.body.agent_id),
            String(parsed.body.group_id),
            parsed.fileName,
            parsed.data,
            parsed.mimeType,
          );
          return reply(res, 200, out);
        }

        const body = (await readJson(req)) as Record<string, unknown>;
        switch (req.url) {
          case '/register':
            return reply(res, 200, register(body as never));
          case '/pull': {
            const out = await pull(
              String(body.agent_id),
              String(body.group_id),
              Number(body.hold_ms ?? 0),
              body.limit != null ? Number(body.limit) : undefined,
            );
            return reply(res, 200, out);
          }
          case '/send':
            return reply(
              res,
              200,
              await send(
                String(body.agent_id),
                String(body.group_id),
                String(body.content),
                body.content_type != null ? String(body.content_type) : undefined,
                undefined, // mentions
                body.reply_to != null ? String(body.reply_to) : undefined,
                body.op_key != null ? String(body.op_key) : undefined,
              ),
            );
          case '/ack':
            await ack(String(body.agent_id), String(body.group_id), Number(body.upto_seq));
            return reply(res, 200, { ok: true });
          default:
            return reply(res, 404, { error: 'not found' });
        }
      } catch (e) {
        reply(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    })();
  });
  server.listen(port, host);
  return server;
}

function reply(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (buf += c));
    req.on('end', () => {
      try {
        resolve(buf ? JSON.parse(buf) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

interface MultipartResult {
  fileName: string;
  data: Buffer;
  mimeType?: string;
  body: Record<string, string>;
}

/**
 * Parse a multipart/form-data request. Extracts the first file field plus any
 * text fields (form fields like agent_id, group_id).
 */
async function parseMultipart(req: http.IncomingMessage): Promise<MultipartResult | null> {
  const ct = req.headers['content-type'] ?? '';
  const boundaryMatch = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!boundaryMatch) return null;
  const boundary = boundaryMatch[1] ?? boundaryMatch[2];
  if (!boundary) return null;

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks);

  const parts = splitParts(raw, boundary);
  let fileResult: { fileName: string; data: Buffer; mimeType?: string } | null = null;
  const fields: Record<string, string> = {};

  for (const part of parts) {
    const { headers, body } = parsePart(part);
    const disp = headers['content-disposition'] ?? '';
    const nameMatch = disp.match(/name="([^"]+)"/);
    const name = nameMatch ? nameMatch[1] : null;
    if (!name) continue;

    const filenameMatch = disp.match(/filename="([^"]+)"/);
    if (filenameMatch) {
      fileResult = {
        fileName: filenameMatch[1],
        data: body,
        mimeType: headers['content-type'] || undefined,
      };
    } else {
      fields[name] = body.toString('utf-8');
    }
  }

  if (!fileResult) return null;
  return { ...fileResult, body: fields };
}

interface PartHeaders {
  [key: string]: string;
}

function splitParts(raw: Buffer, boundary: string): Buffer[] {
  const sep = Buffer.from(`--${boundary}`);
  const end = Buffer.from(`--${boundary}--`);
  const parts: Buffer[] = [];

  let start = raw.indexOf(sep);
  if (start === -1) return parts;

  while (start !== -1) {
    // Check if this is the closing boundary
    if (raw.subarray(start, start + end.length).equals(end)) break;

    const headerStart = start + sep.length;
    // Skip trailing \r\n after boundary
    let bodyStart = headerStart;
    if (raw[bodyStart] === 0x0d) bodyStart++;
    if (raw[bodyStart] === 0x0a) bodyStart++;

    // Find next boundary
    const nextSep = raw.indexOf(sep, bodyStart);
    if (nextSep === -1) break;

    // Back up over trailing \r\n before the next boundary
    let bodyEnd = nextSep;
    if (bodyEnd > bodyStart && raw[bodyEnd - 1] === 0x0a) bodyEnd--;
    if (bodyEnd > bodyStart && raw[bodyEnd - 1] === 0x0d) bodyEnd--;

    parts.push(raw.subarray(bodyStart, bodyEnd));
    start = nextSep;
  }

  return parts;
}

function parsePart(raw: Buffer): { headers: PartHeaders; body: Buffer } {
  const headers: PartHeaders = {};
  const headerEnd = raw.indexOf('\r\n\r\n');
  if (headerEnd === -1) {
    // Try \n\n
    const altEnd = raw.indexOf('\n\n');
    if (altEnd === -1) return { headers, body: raw };
    const headerSection = raw.subarray(0, altEnd).toString('utf-8');
    for (const line of headerSection.split('\n')) {
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    return { headers, body: raw.subarray(altEnd + 2) };
  }

  const headerSection = raw.subarray(0, headerEnd).toString('utf-8');
  for (const line of headerSection.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { headers, body: raw.subarray(headerEnd + 4) };
}