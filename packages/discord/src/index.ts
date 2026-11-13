import { Client, GatewayIntentBits, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { authorized } from '../../protocol/src/index.js';
import { enqueue } from '../../db/src/service.js';
import { pool } from '../../db/src/index.js';
export async function connectDiscord(token:string,owner:string,guild:string) {
 const client=new Client({intents:[GatewayIntentBits.Guilds],allowedMentions:{parse:[]}});
 client.once('clientReady',async()=>{
 await client.application!.commands.set([
 new SlashCommandBuilder().setName('run').setDescription('Queue a task in your local workspace').addStringOption(o=>o.setName('workspace').setDescription('Workspace UUID').setRequired(true)).addStringOption(o=>o.setName('prompt').setDescription('Task').setRequired(true).setMaxLength(16000)),
 new SlashCommandBuilder().setName('status').setDescription('Read a run status').addStringOption(o=>o.setName('run').setDescription('Run UUID').setRequired(true))
 ],guild);
 });
 client.on('interactionCreate',async i=>{
 if(!i.isChatInputCommand()) return;
 if(!authorized(i.user.id,i.guildId??'',owner,guild)){await i.reply({content:'Owner only.',flags:MessageFlags.Ephemeral});return;}
 await i.deferReply({flags:MessageFlags.Ephemeral});
 try {
 if(i.commandName==='run') {const id=await enqueue(i.options.getString('workspace',true),owner,guild,i.options.getString('prompt',true),i.id);await i.editReply('Queued run: '+id);}
 else {const r=await pool.query('SELECT r.status FROM runs r JOIN tasks t ON t.id=r.task_id WHERE r.id=$1 AND t.actor_id=$2',[i.options.getString('run',true),owner]);await i.editReply(r.rows[0]?.status??'Not found');}
 } catch {await i.editReply('Request rejected. Verify workspace and run IDs.');}
 });
 await client.login(token);return client;
}
