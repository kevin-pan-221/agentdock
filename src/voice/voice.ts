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
import { audioMs, type Speak } from "./speech.js";

/** Lines waiting past this many are dropped: hearing a backlog read out minutes late helps no one. */
const MAX_QUEUED = 5;
/** A line still playing this long after its own length is given up on, so one stuck line can't block the rest. */
const PLAY_SLACK_MS = 10_000;

interface Room {
  channelId: string;
  connection: VoiceConnection;
  player: AudioPlayer;
  queue: { line: string; speaker?: string; accent?: string }[];
  playing: boolean;
  /** Counts `hush` calls, so a line being made when someone hushes isn't played after. */
  hushes: number;
  /** Who the line being made or played is from. */
  current?: string;
  /** Each speaker's voice, handed out in the order they first speak, so up to the machine's count all sound different. */
  voices: Map<string, number>;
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
    const room: Room = { channelId: channel.id, connection, player, queue: [], playing: false, hushes: 0, voices: new Map() };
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

  /** Cuts off the line being said and drops those waiting, staying in the call. Says whether there was any. */
  hush(guildId: string): boolean {
    const room = this.rooms.get(guildId);
    if (!room) return false;
    const talking = room.playing || room.queue.length > 0;
    room.hushes++;
    room.queue.length = 0;
    room.player.stop(true);
    return talking;
  }

  /** Cuts off what one speaker is saying and drops their lines waiting, leaving others'. Says whether there was any. */
  skip(guildId: string, speaker: string): boolean {
    const room = this.rooms.get(guildId);
    if (!room) return false;
    const waiting = room.queue.length;
    room.queue = room.queue.filter((item) => item.speaker !== speaker);
    const talking = room.playing && room.current === speaker;
    if (talking) {
      room.hushes++;
      room.player.stop(true);
    }
    return talking || room.queue.length < waiting;
  }

  leaveAll() {
    for (const guildId of [...this.rooms.keys()]) this.leave(guildId);
  }

  /**
   * Says a line in this server's voice channel, after any already waiting; nothing when not in
   * one. `speaker` (an agent's name) keeps the same voice for everything that agent says;
   * `accent` is a language tag like "en-GB" it asked to be heard in.
   */
  say(guildId: string, line: string, speaker?: string, accent?: string) {
    const room = this.rooms.get(guildId);
    if (!room || "missing" in this.speech) return;
    if (room.queue.length >= MAX_QUEUED) room.queue.shift();
    room.queue.push({ line, speaker, accent });
    if (!room.playing) void this.play(guildId, room, this.speech.speak);
  }

  private async play(guildId: string, room: Room, speak: Speak) {
    room.playing = true;
    try {
      for (let next = room.queue.shift(); next !== undefined && this.rooms.get(guildId) === room; next = room.queue.shift()) {
        try {
          const { line, speaker, accent } = next;
          room.current = speaker;
          let voice = speaker === undefined ? undefined : room.voices.get(speaker);
          if (speaker !== undefined && voice === undefined) room.voices.set(speaker, (voice = room.voices.size));
          const hushes = room.hushes;
          const audio = await speak(line, voice, accent);
          if (room.hushes !== hushes) continue;
          room.player.play(createAudioResource(Readable.from([audio]), { inputType: StreamType.Raw }));
          await entersState(room.player, AudioPlayerStatus.Playing, 5_000);
          // A long line plays as long as it takes; a fixed limit cut long ones off mid-sentence.
          await entersState(room.player, AudioPlayerStatus.Idle, audioMs(audio) + PLAY_SLACK_MS);
        } catch (error) {
          this.log("voice error", { guild: guildId, error: error instanceof Error ? error.message : String(error) });
        }
      }
    } finally {
      room.playing = false;
    }
  }
}
