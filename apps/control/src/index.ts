import { readConfig } from '../../../packages/config/src/index.js';
import { pool } from '../../../packages/db/src/index.js';
import { connectDiscord } from '../../../packages/discord/src/index.js';
import { createControlPlane } from './app.js';

const cfg = readConfig();
const plane = createControlPlane({ config: cfg });
await plane.init();
const discord = cfg.DISCORD_TOKEN ? await connectDiscord(cfg.DISCORD_TOKEN, cfg.OWNER_DISCORD_ID, cfg.GUILD_ID) : undefined;
const port = await plane.listen(cfg.PORT, '0.0.0.0');
console.log('Control plane listening', port);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  void discord?.destroy();
  void plane.close().finally(() => pool.end());
});
