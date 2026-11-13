import { z } from 'zod';
const optional = <T extends z.ZodType>(schema:T)=>z.preprocess(v=>v===''?undefined:v,schema.optional());
export const configSchema = z.object({
 DATABASE_URL: z.string().url(), OWNER_DISCORD_ID: z.string().regex(/^\d{5,20}$/),
 GUILD_ID: z.string().regex(/^\d{5,20}$/), ADMIN_TOKEN: z.string().min(32),
 PORT: z.coerce.number().int().min(1).max(65535).default(3000),
 DISCORD_TOKEN: optional(z.string().min(1)), NODE_ENV: z.enum(['development','test','production']).default('development'),
 SHARED_ACCESS: z.literal('false').default('false'),
 // Origin users reach in a browser; used for the OAuth redirect URI, verification URL, CSRF origin checks and cookie flags.
 PUBLIC_URL: z.string().url().default('http://localhost:3000'),
 // HMAC pepper for low-entropy pairing codes; a database leak alone must not allow offline code recovery.
 PAIRING_SECRET: z.string().min(32),
 // Discord OAuth application used only to identify the owner (scope `identify`). Pairing is disabled without it.
 DISCORD_CLIENT_ID: optional(z.string().regex(/^\d{5,20}$/)),
 DISCORD_CLIENT_SECRET: optional(z.string().min(8)),
 // Set only when a reverse proxy you control appends the client address to X-Forwarded-For.
 TRUST_PROXY: z.enum(['true','false']).default('false')
}).superRefine((c,ctx)=>{
 const url=new URL(c.PUBLIC_URL);
 if(url.pathname!=='/'||url.search||url.hash) ctx.addIssue({code:'custom',path:['PUBLIC_URL'],message:'must be an origin without path'});
 if(c.NODE_ENV==='production'&&url.protocol!=='https:') ctx.addIssue({code:'custom',path:['PUBLIC_URL'],message:'must use https in production'});
 if(!!c.DISCORD_CLIENT_ID!==!!c.DISCORD_CLIENT_SECRET) ctx.addIssue({code:'custom',path:['DISCORD_CLIENT_SECRET'],message:'set both DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET'});
 if(c.PAIRING_SECRET===c.ADMIN_TOKEN) ctx.addIssue({code:'custom',path:['PAIRING_SECRET'],message:'must differ from ADMIN_TOKEN'});
});
export type Config = z.infer<typeof configSchema>;
export const readConfig = () => configSchema.parse(process.env);
