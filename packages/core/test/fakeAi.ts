import type { AiClient, AiRequest } from '../src/ports';

/** Test AiClient: records requests and validates the responder's output with the request schema. */
export class FakeAiClient implements AiClient {
  calls: AiRequest<unknown>[] = [];
  constructor(private readonly responder: (req: AiRequest<unknown>) => unknown) {}
  async structured<T>(req: AiRequest<T>): Promise<T> {
    this.calls.push(req as AiRequest<unknown>);
    const raw = await this.responder(req as AiRequest<unknown>);
    return req.schema.parse(raw);
  }
}
