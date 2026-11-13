import { z } from 'zod';
export const provider = z.enum(['codex','claude']);
export const start = z.object({type:z.literal('turn.start'), id:z.string().uuid(), runId:z.string().uuid(), workspace:z.string().min(1).max(80), provider, owner:z.string(), text:z.string().min(1).max(16000)}).strict();
export const terminal = z.object({type:z.literal('turn.terminal'), id:z.string().uuid(), runId:z.string().uuid(), status:z.enum(['completed','failed','unknown']), code:z.enum(['provider_unqualified','workspace_denied','recovery_required'])}).strict();
export const revoked = z.object({type:z.literal('device.revoked')}).strict();
export const frame = z.discriminatedUnion('type',[start,terminal,revoked]);
/** WebSocket close code sent when the device identity has been revoked. Connectors must not reconnect. */
export const REVOKED_CLOSE_CODE = 4003;
export type Start = z.infer<typeof start>;
export function parseFrame(value: string) { if(Buffer.byteLength(value)>262144) throw Error('frame_too_large'); return frame.parse(JSON.parse(value)); }
export function authorized(actor:string,guild:string,owner:string,allowedGuild:string) {return actor===owner && guild===allowedGuild;}
