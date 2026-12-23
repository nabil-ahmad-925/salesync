import type { APIGatewayProxyEventV2WithLambdaAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { z } from 'zod';
import type { AuthContext } from '../types/auth';
import type { Permission } from '../types/permissions';
import { HttpError, forbidden } from './errors';
import { respond } from './respond';
import { getRolePermissions } from './permissions';
import { runWithTenant } from '../db/tenant-context';

export type ApiEvent = APIGatewayProxyEventV2WithLambdaAuthorizer<AuthContext>;
export interface Req {
  ctx: AuthContext;
  params: Record<string, string>;
  query: Record<string, string>;
  event: ApiEvent;
  permissions: ReadonlySet<Permission>;
  can(p: Permission): boolean;
}
type RouteFn = (event: ApiEvent, params: Record<string, string>) => Promise<APIGatewayProxyStructuredResultV2>;
interface Route { method: string; segments: string[]; fn: RouteFn }

export const API_PREFIX = '/api/v1';
export const NoBody = z.unknown();

   
                                                                              
                                                                                            
   
export function withAuth<B, R>(
  permission: Permission | Permission[] | null,
  bodySchema: z.ZodType<B>,
  fn: (req: Req, body: B) => Promise<R>,
  opts: { status?: number } = {},
): RouteFn {
  return async (event, params) => {
    const ctx = event.requestContext.authorizer.lambda;
    return runWithTenant(ctx.tenantId, async () => {
    const perms = await getRolePermissions(ctx.roleId);
    const needed = permission === null ? [] : Array.isArray(permission) ? permission : [permission];
    if (needed.length && !needed.some((p) => perms.has(p))) throw forbidden();
    let raw: unknown = {};
    if (event.body) {
      try { raw = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body); }
      catch { throw new HttpError('invalid_body', 'Body is not valid JSON'); }
    }
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) throw new HttpError('invalid_body', 'Request body failed validation', parsed.error.issues);
    const req: Req = {
      ctx, params, event, permissions: perms, can: (p) => perms.has(p),
      query: Object.fromEntries(Object.entries(event.queryStringParameters ?? {}).filter(([, v]) => v !== undefined)) as Record<string, string>,
    };
    const result = await fn(req, parsed.data);
    return respond(opts.status ?? 200, result);
    });
  };
}

                                                                                                               
export function createRouter() {
  const routes: Route[] = [];
  const add = (method: string, path: string, fn: RouteFn) => { routes.push({ method, segments: path.split('/').filter(Boolean), fn }); };
  return {
    get: (path: string, fn: RouteFn) => add('GET', path, fn),
    post: (path: string, fn: RouteFn) => add('POST', path, fn),
    put: (path: string, fn: RouteFn) => add('PUT', path, fn),
    patch: (path: string, fn: RouteFn) => add('PATCH', path, fn),
    delete: (path: string, fn: RouteFn) => add('DELETE', path, fn),
    async handle(event: ApiEvent): Promise<APIGatewayProxyStructuredResultV2> {
      try {
        const method = event.requestContext.http.method.toUpperCase();
        const path = event.rawPath.startsWith(API_PREFIX) ? event.rawPath.slice(API_PREFIX.length) : event.rawPath;
        const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
        let pathMatched = false;
        for (const r of routes) {
          if (r.segments.length !== parts.length) continue;
          const params: Record<string, string> = {};
          const ok = r.segments.every((seg, i) => {
            if (seg.startsWith('{') && seg.endsWith('}')) { params[seg.slice(1, -1)] = parts[i]!; return true; }
            return seg === parts[i];
          });
          if (!ok) continue;
          pathMatched = true;
          if (r.method === method) return await r.fn(event, params);
        }
        return respond(pathMatched ? 405 : 404, { error: pathMatched ? 'method_not_allowed' : 'not_found', message: 'No such route' });
      } catch (err) {
        if (err instanceof HttpError) return respond(err.status, { error: err.code, message: err.message, issues: err.issues });
        console.error('unhandled', err);
        return respond(500, { error: 'internal', message: 'Something went wrong' });
      }
    },
  };
}
