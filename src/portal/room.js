import { SlashCommandBuilder } from 'discord.js';
import { playQuery } from '../commands/play.js';
import { requireControl, requireUserVoice } from '../utils/guards.js';
import { ephemeralText } from '../utils/messages.js';
import { trackIdentity } from '../utils/presentation.js';
import { suggestions, voteForSuggestion } from '../utils/radio.js';
import { chooseRoomSeed, playRoomSeed } from '../utils/song-picker.js';
import { fail } from './errors.js';
import { publicTrackId } from './selections.js';

// The portal has its own song picker. Discord uses the /mix start modal and
// the private player menu, both backed by the same room and ballot state.
export const data = new SlashCommandBuilder().setName('room').setDescription('Listen together in voice')
  .addSubcommand(s => s.setName('start').setDescription('Start an idle room mix')
    .addChannelOption(o => o.setName('voice').setDescription('Your voice channel').setRequired(true))
    .addStringOption(o => o.setName('query').setDescription('Starting song or public music link').setMaxLength(200)))
  .addSubcommand(s => s.setName('vote').setDescription('Choose the next autoplay song')
    .addStringOption(o => o.setName('ballot').setDescription('Current ballot').setRequired(true).setMinLength(16).setMaxLength(16)));

export async function execute(interaction) {
  if (interaction.options.getSubcommand() === 'vote') {
    const player = await requireControl(interaction, { checkDJ: false });
    if (!player) return;
    const track = suggestions(player).find(item => publicTrackId(item) === interaction.portalExpectedTrackId);
    if (!track || !voteForSuggestion(player, interaction.client, interaction.user.id, interaction.options.getString('ballot'), trackIdentity(track))) {
      fail(409, 'closed_ballot', 'The choices changed. Check the current vote and try again.');
    }
    return interaction.reply(ephemeralText('Vote counted.'));
  }
  const query = interaction.options.getString('query');
  if (query) return playQuery(interaction, query, { roomMix: true });
  const channel = await requireUserVoice(interaction, { checkBotAccess: true });
  if (!channel) return;
  const seed = chooseRoomSeed(interaction, channel);
  if (!seed) return interaction.reply(ephemeralText('Choose a starting song to get the room mix going.'));
  return playRoomSeed(interaction, channel, seed);
}
