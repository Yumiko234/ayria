const {
  SlashCommandBuilder, ChannelType, MessageFlags, PermissionFlagsBits, EmbedBuilder,
  ModalBuilder, ActionRowBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { hasAnyRole, ADMIN_ROLES } = require('../utils/permissions');
const { mentionsFor } = require('../utils/mentions');
const { parseParis } = require('../utils/parisTime');

const DEFAULT_COLOR = 0x8FA382;
const EPHEMERAL = [MessageFlags.Ephemeral];
const stamp = date => `<t:${Math.floor(new Date(date).getTime() / 1000)}:F>`;

const field = (id, label, style, max, required = false) => new ActionRowBuilder().addComponents(
  new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(required),
);

async function create(interaction) {
  const opt = interaction.options;
  const channel = opt.getChannel('salon');
  const useEmbed = opt.getBoolean('embed') ?? false;
  const sendAt = parseParis(opt.getString('date'), opt.getString('heure'));
  const fail = msg => interaction.reply({ content: `❌ ${msg}`, flags: EPHEMERAL });

  if (!sendAt) return fail('Date ou heure invalide (format `JJ/MM/AAAA` et `HH:MM`, heure de Paris).');
  if (sendAt.getTime() < Date.now() + 60_000) return fail("L'envoi doit être prévu au moins 1 minute à l'avance.");

  const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
  if (useEmbed) needed.push(PermissionFlagsBits.EmbedLinks);
  if (!channel.permissionsFor(interaction.guild.members.me)?.has(needed)) {
    return fail(`Il me manque des permissions dans ${channel}.`);
  }

  const customId = `programmer:${interaction.id}`;
  const rows = useEmbed
    ? [
        field('content', 'Texte au-dessus de l\'embed (facultatif)', TextInputStyle.Paragraph, 2000),
        field('title', 'Titre', TextInputStyle.Short, 256),
        field('description', 'Description', TextInputStyle.Paragraph, 4000, true),
        field('image', 'URL de l\'image (facultatif)', TextInputStyle.Short, 500),
        field('color', 'Couleur hexa (défaut : #8FA382)', TextInputStyle.Short, 7),
      ]
    : [field('content', 'Message', TextInputStyle.Paragraph, 2000, true)];

  await interaction.showModal(new ModalBuilder().setCustomId(customId).setTitle('Message programmé').addComponents(...rows));

  const modal = await interaction.awaitModalSubmit({
    time: 14 * 60_000,
    filter: i => i.customId === customId && i.user.id === interaction.user.id,
  }).catch(() => null);
  if (!modal) return;

  await modal.deferReply({ flags: EPHEMERAL });
  const value = id => (useEmbed || id === 'content' ? modal.fields.getTextInputValue(id).trim() : '');
  const role = opt.getRole('mention');
  // Le rôle @everyone a le même identifiant que le serveur
  const tag = role && (role.id === interaction.guild.id ? '@everyone' : `<@&${role.id}>`);
  const content = [tag, value('content')].filter(Boolean).join('\n') || null;
  if (content?.length > 2000) return modal.editReply('❌ Message trop long avec la mention.');
  const allowed = mentionsFor(interaction.member, channel, content ?? '');

  let embed = null;
  if (useEmbed) {
    const image = value('image');
    const color = value('color').replace('#', '');
    if (image && !/^https?:\/\/\S+$/i.test(image)) return modal.editReply('❌ URL d\'image invalide.');
    if (color && !/^[0-9a-f]{6}$/i.test(color)) return modal.editReply('❌ Couleur invalide (ex. `#8FA382`).');
    const builder = new EmbedBuilder()
      .setDescription(value('description'))
      .setColor(color ? parseInt(color, 16) : DEFAULT_COLOR);
    if (value('title')) builder.setTitle(value('title'));
    if (image) builder.setImage(image);
    embed = builder.toJSON();
  }

  // Le modal a pu rester ouvert jusqu'après l'heure choisie
  if (sendAt.getTime() <= Date.now()) return modal.editReply('❌ L\'heure choisie est déjà passée.');

  const { data, error } = await interaction.client.db.from('scheduled_messages').insert({
    guild_id: interaction.guild.id,
    channel_id: channel.id,
    author_id: interaction.user.id,
    content,
    embed,
    allowed_mentions: allowed,
    send_at: sendAt.toISOString(),
  }).select('id').single();

  if (error) {
    console.error('[/programmer] Insertion :', error.message);
    return modal.editReply('❌ Enregistrement impossible (voir les logs).');
  }

  return modal.editReply({
    content: `✅ Message **#${data.id}** programmé dans ${channel} pour le ${stamp(sendAt)}.\n**Aperçu :**`,
  }).then(() => modal.followUp({
    content: content ?? undefined,
    embeds: embed ? [embed] : [],
    allowedMentions: { parse: [] },
    flags: EPHEMERAL,
  }));
}

async function list(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });
  const { data, error } = await interaction.client.db.from('scheduled_messages')
    .select('id, channel_id, send_at, content, embed')
    .eq('guild_id', interaction.guild.id).eq('status', 'pending')
    .order('send_at').limit(15);
  if (error) return interaction.editReply('❌ Lecture impossible (voir les logs).');
  if (!data.length) return interaction.editReply('Aucun message programmé.');

  const lines = data.map(m => {
    const preview = (m.embed?.title || m.embed?.description || m.content || '').replace(/\s+/g, ' ').slice(0, 50);
    return `**#${m.id}** · <#${m.channel_id}> · ${stamp(m.send_at)}\n> ${preview}`;
  });
  return interaction.editReply({ content: lines.join('\n').slice(0, 2000), allowedMentions: { parse: [] } });
}

async function cancel(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });
  const id = interaction.options.getInteger('id');
  const { data, error } = await interaction.client.db.from('scheduled_messages')
    .update({ status: 'cancelled' })
    .eq('id', id).eq('guild_id', interaction.guild.id).eq('status', 'pending')
    .select('id').maybeSingle();
  if (error) return interaction.editReply('❌ Annulation impossible (voir les logs).');
  return interaction.editReply(data ? `✅ Message **#${id}** annulé.` : `❌ Aucun message en attente avec l'identifiant #${id}.`);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('programmer')
    .setDescription('Messages programmés')
    .addSubcommand(s => s.setName('creer').setDescription('Programmer un message')
      .addChannelOption(o => o.setName('salon').setDescription('Salon de destination')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true))
      .addStringOption(o => o.setName('date').setDescription('JJ/MM/AAAA').setRequired(true))
      .addStringOption(o => o.setName('heure').setDescription('HH:MM (heure de Paris)').setRequired(true))
      .addBooleanOption(o => o.setName('embed').setDescription('Envoyer sous forme d\'embed'))
      .addRoleOption(o => o.setName('mention').setDescription('Rôle à notifier')))
    .addSubcommand(s => s.setName('liste').setDescription('Voir les messages en attente'))
    .addSubcommand(s => s.setName('annuler').setDescription('Annuler un message')
      .addIntegerOption(o => o.setName('id').setDescription('Identifiant du message').setRequired(true))),

  async execute(interaction) {
    if (!interaction.inGuild()) {
      return interaction.reply({ content: 'Cette commande ne fonctionne que sur un serveur.', flags: EPHEMERAL });
    }
    if (!hasAnyRole(interaction.member, ADMIN_ROLES)) {
      return interaction.reply({ content: '❌ Réservé à l\'administration.', flags: EPHEMERAL });
    }
    const sub = interaction.options.getSubcommand();
    if (sub === 'creer') return create(interaction);
    if (sub === 'liste') return list(interaction);
    return cancel(interaction);
  },
};
