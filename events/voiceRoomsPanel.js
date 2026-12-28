const {
  ActionRowBuilder, UserSelectMenuBuilder, ModalBuilder,
  TextInputBuilder, TextInputStyle, MessageFlags,
} = require('discord.js');
const { table, getRoom, setPrivacy } = require('../utils/voiceRooms');
const { hasAnyRole, ADMIN_ROLES } = require('../utils/permissions');

const LABELS = { allow: 'autoriser', kick: 'expulser', ban: 'bannir', mute: 'mute', unmute: 'démute' };
const EPHEMERAL = [MessageFlags.Ephemeral];

module.exports = {
  name: 'interactionCreate',
  async execute(interaction) {
    if (!interaction.customId?.startsWith('vr:')) return;
    const { client, channel, user, guild } = interaction;
    const [, action, sub] = interaction.customId.split(':');
    const say = content => (interaction.deferred
      ? interaction.editReply({ content, components: [] })
      : interaction.reply({ content, flags: EPHEMERAL }));

    const room = await getRoom(client, channel.id);
    if (!room) return say('❌ Ce salon n\'est plus géré.');

    if (action === 'claim') {
      if (room.owner_id === user.id) return say('Tu es déjà propriétaire.');
      if (!channel.members.has(user.id)) return say('❌ Rejoins le salon pour le récupérer.');
      if (channel.members.has(room.owner_id)) return say('❌ Le propriétaire est encore présent.');
      await table(client).update({ owner_id: user.id }).eq('channel_id', channel.id);
      await channel.permissionOverwrites.edit(user.id, { ViewChannel: true, Connect: true, Speak: true });
      return say('✅ Ce salon est maintenant le tien.');
    }

    if (room.owner_id !== user.id) return say('❌ Réservé au propriétaire du salon.');

    if (action === 'limit') {
      return interaction.showModal(new ModalBuilder().setCustomId('vr:setlimit').setTitle('Limite de participants')
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
          .setCustomId('value').setLabel('De 0 à 99 (0 = illimité)').setStyle(TextInputStyle.Short).setMaxLength(2))));
    }

    if (LABELS[action]) {
      return interaction.reply({
        content: `Qui veux-tu ${LABELS[action]} ?`,
        components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(`vr:do:${action}`))],
        flags: EPHEMERAL,
      });
    }

    await interaction.deferReply({ flags: EPHEMERAL });
    try {
      if (action === 'setlimit') {
        const value = interaction.fields.getTextInputValue('value').trim();
        if (!/^\d{1,2}$/.test(value)) return say('❌ Entre un nombre de 0 à 99.');
        await channel.setUserLimit(Number(value));
        return say(`✅ Limite : ${Number(value) || 'illimitée'}.`);
      }
      if (action === 'private' || action === 'public') {
        await setPrivacy(channel, action === 'private');
        return say(action === 'private' ? '🔒 Salon privé.' : '🔓 Salon public.');
      }
      if (action === 'do') {
        const target = await guild.members.fetch(interaction.values[0]);
        if (target.id === user.id || target.user.bot) return say('❌ Impossible sur toi-même ou sur un bot.');
        if (sub !== 'allow' && sub !== 'unmute' && hasAnyRole(target, ADMIN_ROLES)) {
          return say('❌ Impossible sur un membre de l\'administration.');
        }
        const inRoom = target.voice.channelId === channel.id;
        const perms = channel.permissionOverwrites;

        if (sub === 'allow') await perms.edit(target.id, { ViewChannel: true, Connect: true });
        if (sub === 'kick') {
          if (!inRoom) return say('❌ Ce membre n\'est pas dans ton salon.');
          await target.voice.disconnect();
        }
        if (sub === 'ban') {
          await perms.edit(target.id, { Connect: false });
          if (inRoom) await target.voice.disconnect();
        }
        if (sub === 'mute') await perms.edit(target.id, { Speak: false });
        if (sub === 'unmute') await perms.edit(target.id, { Speak: null });
        return say(`✅ Action « ${LABELS[sub]} » appliquée à ${target}.`);
      }
    } catch (err) {
      console.error('[Vocaux] Action :', err.message);
      return say('❌ Action impossible (vérifie les permissions du bot).');
    }
  },
};
