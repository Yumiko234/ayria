const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, MessageFlags } = require('discord.js');

const TYPES = ['warn', 'mute', 'kick', 'ban']; // unban, unmute, purge… ne sont pas des sanctions
const MAX_PAGES = 5;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('sanctions-par')
    .setDescription('Affiche les sanctions infligées par un modérateur')
    .addUserOption(o => o.setName('moderateur').setDescription('Auteur des sanctions').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

  async execute(interaction) {
    await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
    const mod = interaction.options.getUser('moderateur');

    const { data: rows, error, count } = await interaction.client.db
      .from('sanctions')
      .select('id, user_id, type, raison, date', { count: 'exact' })
      .eq('guild_id', interaction.guild.id)
      .eq('moderator_id', mod.id)
      .in('type', TYPES)
      .order('id', { ascending: false })
      .limit(200);

    if (error) {
      console.error('Supabase (sanctions-par) :', error.message);
      return interaction.editReply('Erreur lors de la récupération des sanctions.');
    }
    if (!rows.length) return interaction.editReply(`Aucune sanction infligée par **${mod.displayName}**.`);

    // Une page = un embed = un message (limite Discord : 6000 caractères d'embeds par message)
    const pages = [];
    let current = '';
    let shown = 0;
    for (const row of rows) {
      const when = Math.floor(new Date(row.date).getTime() / 1000);
      const reason = String(row.raison ?? '—').slice(0, 300);
      const line = `**[#${row.id}] \`${row.type}\`** — <@${row.user_id}>, <t:${when}:d>\n↳ ${reason}`;
      if (current && current.length + line.length + 2 > 4000) {
        pages.push(current);
        current = '';
        if (pages.length === MAX_PAGES) break;
      }
      current += (current ? '\n\n' : '') + line;
      shown++;
    }
    if (current) pages.push(current);

    const embeds = pages.map(page => new EmbedBuilder()
      .setTitle(`📋 Sanctions infligées par ${mod.displayName} (${count})`)
      .setColor('#ff0000')
      .setDescription(page)
      .setFooter({ text: `${shown} affichées sur ${count}, de la plus récente à la plus ancienne` }));

    await interaction.editReply({ embeds: [embeds[0]] });
    for (const embed of embeds.slice(1)) {
      await interaction.followUp({ embeds: [embed], flags: [MessageFlags.Ephemeral] });
    }
  },
};