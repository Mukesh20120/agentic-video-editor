import { randomBytes } from 'node:crypto';

export interface MultipartFile { field: string; filename: string; content: Buffer; contentType?: string }

/** Builds a multipart/form-data body for Fastify `inject`. Parts are emitted in the given order. */
export function multipart(parts: (Record<string, string> | MultipartFile)[]): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----ave${randomBytes(8).toString('hex')}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    if ('content' in part && Buffer.isBuffer(part.content)) {
      const f = part as MultipartFile;
      chunks.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.filename}"\r\n`
        + `Content-Type: ${f.contentType ?? 'application/octet-stream'}\r\n\r\n`,
      ));
      chunks.push(f.content, Buffer.from('\r\n'));
    } else {
      for (const [k, v] of Object.entries(part as Record<string, string>)) {
        chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
      }
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
