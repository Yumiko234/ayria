const {
  ChannelType, PermissionFlagsBits: P, EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');

const HUB_ID = '1520020750214369311';
const CATEGORY_ID = '1520018335654350940';

const table = client => client.db.from('voice_rooms');

async function getRoom(client, channelId) {
  const { data, error } = await table(client).select('*').eq('channel_id', channelId).maybeSingle();
  if (error) console.error('[Vocaux] Lecture :', error.message);
  return data;
}

function panel(ownerId) {
  const button = (id, label, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`vr:${id}`).setLabel(label).setStyle(style);
  return {
    content: `<@${ownerId}>`,
    allowedMentions: { users: [ownerId] },
    embeds: [new EmbedBuilder().setColor(0x8FA382).setTitle('🎙️ Ton salon vocal')
      .setDescription('Gère ton salon avec les boutons ci-dessous.\n**Autoriser** permet aussi de débannir.')],
    components: [
      new ActionRowBuilder().addComponents(button('limit', 'Limite'), button('private', 'Privé'), button('public', 'Public'), button('claim', 'Récupérer')),
      new ActionRowBuilder().addComponents(button('allow', 'Autoriser', ButtonStyle.Success), button('kick', 'Expulser', ButtonStyle.Danger), button('ban', 'Bannir', ButtonStyle.Danger), button('mute', 'Mute'), button('unmute', 'Démute')),
    ],
  };
}

const creating = new Set();

async function createRoom(client, member) {
  if (creating.has(member.id)) return;
  creating.add(member.id);
  try {
    const guild = member.guild;
    // Un seul salon par personne : on la renvoie dans le sien
    const { data: existing } = await table(client).select('channel_id').eq('guild_id', guild.id).eq('owner_id', member.id);
    for (const row of existing ?? []) {
      const old = guild.channels.cache.get(row.channel_id);
      if (old) return await member.voice.setChannel(old);
    }

    const category = await guild.channels.fetch(CATEGORY_ID);
    const channel = await guild.channels.create({
      name: `Salon de ${member.displayName}`.slice(0, 100),
      type: ChannelType.GuildVoice,
      parent: category,
      permissionOverwrites: [...category.permissionOverwrites.cache.values()],
    });
    try {
      await channel.permissionOverwrites.edit(client.user.id, { ViewChannel: true, Connect: true, SendMessages: true, EmbedLinks: true });
      await channel.permissionOverwrites.edit(member.id, { ViewChannel: true, Connect: true, Speak: true });
      const { error } = await table(client).insert({ channel_id: channel.id, guild_id: guild.id, owner_id: member.id });
      if (error) throw new Error(error.message);
      await member.voice.setChannel(channel);
    } catch (err) {
      await channel.delete().catch(() => {});
      await table(client).delete().eq('channel_id', channel.id);
      throw err;
    }
    await channel.send(panel(member.id));
  } finally {
    creating.delete(member.id);
  }
}

async function removeIfEmpty(client, channel, channelId) {
  if (channel && channel.members.size > 0) return;
  if (!await getRoom(client, channelId)) return; // ne supprime que les salons créés par le bot
  if (channel) await channel.delete();
  await table(client).delete().eq('channel_id', channelId);
}

/** Ferme (Connect = false) ou rétablit les réglages de la catégorie. */
async function setPrivacy(channel, isPrivate) {
  const category = channel.parent;
  const targets = new Set([channel.guild.roles.everyone.id]);
  for (const o of category.permissionOverwrites.cache.values()) {
    if (o.type === 0) targets.add(o.id); // 0 = rôle
  }
  if (isPrivate) {
    for (const m of channel.members.values()) await channel.permissionOverwrites.edit(m.id, { Connect: true });
  }
  for (const id of targets) {
    const base = category.permissionOverwrites.cache.get(id);
    const original = base?.allow.has(P.Connect) ? true : base?.deny.has(P.Connect) ? false : null;
    await channel.permissionOverwrites.edit(id, { Connect: isPrivate ? false : original });
  }
}

module.exports = { HUB_ID, table, getRoom, createRoom, removeIfEmpty, setPrivacy };
