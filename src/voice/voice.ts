import { Readable } from "node:stream";
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type VoiceConnection,
} from "@discordjs/voice";
import type { VoiceBasedChannel } from "discord.js";
import type { Log } from "../log.js";
import type { Speak } from "./speech.js";

/** Lines waiting past this many are dropped: hearing a backlog read out minutes late helps no one. */
const MAX_QUEUED = 5;
/** A line that hasn't finished playing by then is given up on, so one stuck line can't block the rest. */
const PLAY_TIMEOUT_MS = 30_000;

interface Room {
  channelId: string;
  connection: VoiceConnection;
  player: AudioPlayer;
  queue: string[];
  playing: boolean;
}

/**
 * The bot in a voice channel, one per server, saying short lines about its agents' work. It
 * listens to nothing (it joins deafened) and never reads out what agents write.
 */
export class Voice {
  private readonly rooms = new Map<string, Room>();

  constructor(
    private readonly speech: { speak: Speak } | { missing: string },
    private readonly log: Log = () => {},
  ) {}

  /** The channel the bot is in on this server, if any. */
  channelIn(guildId: string): string | undefined {
    return this.rooms.get(guildId)?.channelId;
  }

  /** Joins a voice channel, moving from another on the same server; says what happened. */
  async join(channel: VoiceBasedChannel): Promise<string> {
    if ("missing" in this.speech) return `I can't speak on this machine yet: it needs ${this.speech.missing}. Install it and restart me.`;
    const me = channel.guild.members.me;
    if (me && !channel.permissionsFor(me).has(["Connect", "Speak"]))
      return `I need the Connect and Speak permissions in ${channel.name}. Grant them to my role, then say \`join\` again.`;
    this.leave(channel.guild.id);
    const connection = joinVoiceChannel({ channelId: channel.id, guildId: channel.guild.id, adapterCreator: channel.guild.voiceAdapterCreator, selfDeaf: true });
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch {
      connection.destroy();
      return `I couldn't connect to ${channel.name}. Try again in a moment.`;
    }
    const player = createAudioPlayer();
    connection.subscribe(player);
    const room: Room = { channelId: channel.id, connection, player, queue: [], playing: false };
    this.rooms.set(channel.guild.id, room);
    // A dropped connection gets a few seconds to come back (Discord moves calls between servers).
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      Promise.race([entersState(connection, VoiceConnectionStatus.Signalling, 5_000), entersState(connection, VoiceConnectionStatus.Connecting, 5_000)]).catch(() =>
        this.leave(channel.guild.id),
      );
    });
    this.log("voice join", { guild: channel.guild.id, channel: channel.id });
    return `Joined 🔊 ${channel.name}. I'll read out agents' questions and approvals, say when one can't finish, and agents can talk here when they have something to say. Say \`leave\` to send me away.`;
  }

  leave(guildId: string): boolean {
    const room = this.rooms.get(guildId);
    if (!room) return false;
    this.rooms.delete(guildId);
    room.queue.length = 0;
    room.player.stop(true);
    if (room.connection.state.status !== VoiceConnectionStatus.Destroyed) room.connection.destroy();
    this.log("voice leave", { guild: guildId });
    return true;
  }

  leaveAll() {
    for (const guildId of [...this.rooms.keys()]) this.leave(guildId);
  }

  /** Says a line in this server's voice channel, after any already waiting; nothing when not in one. */
  say(guildId: string, line: string) {
    const room = this.rooms.get(guildId);
    if (!room || "missing" in this.speech) return;
    if (room.queue.length >= MAX_QUEUED) room.queue.shift();
    room.queue.push(line);
    if (!room.playing) void this.play(guildId, room, this.speech.speak);
  }

  private async play(guildId: string, room: Room, speak: Speak) {
    room.playing = true;
    try {
      for (let line = room.queue.shift(); line !== undefined && this.rooms.get(guildId) === room; line = room.queue.shift()) {
        try {
          const audio = await speak(line);
          room.player.play(createAudioResource(Readable.from([audio]), { inputType: StreamType.Raw }));
          await entersState(room.player, AudioPlayerStatus.Playing, 5_000);
          await entersState(room.player, AudioPlayerStatus.Idle, PLAY_TIMEOUT_MS);
        } catch (error) {
          this.log("voice error", { guild: guildId, error: error instanceof Error ? error.message : String(error) });
        }
      }
    } finally {
      room.playing = false;
    }
  }
}
