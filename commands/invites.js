const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const T = require('../utils/inviteTracker');

const COLOR = 9413506;
const PER_PAGE = 15;
const ts = date => `<t:${Math.floor(new Date(date).getTime() / 1000)}:d>`;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('invites')
    .setDescription('Suivi des invitations')
    .addSubcommand(s => s.setName('stats').setDescription('Totaux d\'invitations d\'un membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre (toi par défaut)')))
    .addSubcommand(s => s.setName('liste').setDescription('Qui un membre a invité')
      .addUserOption(o => o.setName('membre').setDescription('Membre (toi par défaut)'))
      .addStringOption(o => o.setName('filtre').setDescription('Présents ou partis')
        .addChoices({ name: 'Présents', value: 'present' }, { name: 'Partis', value: 'left' }))
      .addIntegerOption(o => o.setName('page').setDescription('Numéro de page').setMinValue(1)))
    .addSubcommand(s => s.setName('qui').setDescription('Qui a invité ce membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre recherché').setRequired(true)))
    .addSubcommand(s => s.setName('classement').setDescription('Top 10 des inviteurs')),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const ephemeral = sub === 'liste' || sub === 'qui';
    await interaction.deferReply(ephemeral ? { flags: [MessageFlags.Ephemeral] } : {});

    const db = interaction.client.db;
    const guildId = interaction.guild.id;
    const user = interaction.options.getUser('membre') ?? interaction.user;
    const embed = new EmbedBuilder().setColor(COLOR).setTimestamp();

    if (sub === 'qui') {
      const rows = await T.fetchRows(db, guildId, q => q.eq('user_id', user.id));
      const lines = rows.slice(-10).reverse().map(r => {
        const by = r.inviter_id ? `<@${r.inviter_id}> (\`${r.code}\`)`
          : r.source === 'vanity' ? 'le lien personnalisé du serveur' : 'une invitation inconnue';
        return `• Arrivé le ${ts(r.joined_at)} via ${by} — ${r.left_at ? `parti le ${ts(r.left_at)}` : '**présent**'}`;
      });
      embed.setTitle(`🔎 Arrivées de ${user.username}`)
        .setDescription(lines.join('\n') || 'Aucune arrivée enregistrée (antérieure au suivi ?).');
      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'classement') {
      const all = T.groupByInviter(await T.fetchRows(db, guildId));
      const top = [...all]
        .map(([id, invited]) => ({ id, ...T.summarize(invited) }))
        .sort((a, b) => b.present - a.present || b.total - a.total)
        .slice(0, 10);
      embed.setTitle('🏆 Classement des inviteurs').setDescription(
        top.map((s, i) => `**${i + 1}.** <@${s.id}> — **${s.present}** présents · ${s.total} au total · ${s.left} partis`)
          .join('\n') || 'Aucune invitation enregistrée.');
      return interaction.editReply({ embeds: [embed] });
    }

    const rows = await T.fetchRows(db, guildId, q => q.eq('inviter_id', user.id));
    const invited = T.groupByInviter(rows).get(user.id) ?? new Map();

    if (sub === 'stats') {
      const s = T.summarize(invited);
      embed.setTitle(`📨 Invitations de ${user.username}`).addFields(
        { name: 'Total', value: `${s.total}`, inline: true },
        { name: 'Présents', value: `${s.present}`, inline: true },
        { name: 'Partis', value: `${s.left}`, inline: true },
        { name: 'Retours', value: `${s.returns}`, inline: true },
      );
      return interaction.editReply({ embeds: [embed] });
    }

    const filter = interaction.options.getString('filtre');
    const list = [...invited.values()]
      .filter(r => !filter || (filter === 'left') === Boolean(r.left_at))
      .sort((a, b) => new Date(b.joined_at) - new Date(a.joined_at));
    const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
    const page = Math.min(interaction.options.getInteger('page') ?? 1, pages);
    const lines = list.slice((page - 1) * PER_PAGE, page * PER_PAGE).map(r =>
      `${r.left_at ? '🔴' : '🟢'} <@${r.user_id}> — arrivé le ${ts(r.joined_at)}${r.left_at ? `, parti le ${ts(r.left_at)}` : ''}`);

    embed.setTitle(`👥 Invités par ${user.username}`)
      .setDescription(lines.join('\n') || 'Personne à afficher.')
      .setFooter({ text: `Page ${page}/${pages} • ${list.length} personne(s)` });
    return interaction.editReply({ embeds: [embed] });
  },
};