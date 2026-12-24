const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('userinfo')
        .setDescription('Affiche les informations d\'un utilisateur')
        .addUserOption(option =>
            option
                .setName('utilisateur')
                .setDescription('L\'utilisateur dont vous voulez voir les infos (facultatif)')
                .setRequired(false)),
    async execute(interaction) {
        // Discord exige une réponse en 3 s : on diffère avant les appels à l'API
        await interaction.deferReply();

        const targetUser = interaction.options.getUser('utilisateur') || interaction.user;
        let targetMember = interaction.guild.members.cache.get(targetUser.id);

        if (!targetMember) {
            try {
                targetMember = await interaction.guild.members.fetch(targetUser.id);
            } catch (error) {
                return await interaction.editReply({ content: 'Ce membre est introuvable sur le serveur.' });
            }
        }

        // --- Gestion des Badges HypeSquad ---
        const flags = (await targetUser.fetchFlags()).toArray();
        let hypesquadEmoji = "";
        if (flags.includes('HypeSquadOnlineHouse1')) hypesquadEmoji = "<:HPBravery:1567088929826537542> ";
        if (flags.includes('HypeSquadOnlineHouse2')) hypesquadEmoji = "<:HPBrillance:1567088861702787122> ";
        if (flags.includes('HypeSquadOnlineHouse3')) hypesquadEmoji = "<:HPBalance:1567088895924117635> ";

        // --- Gestion des Rôles (Mentions, triés du plus élevé au moins élevé) ---
        const roles = targetMember.roles.cache
            .filter(role => role.name !== '@everyone')
            .sort((a, b) => b.position - a.position)
            .map(role => `<@&${role.id}>`)
            .join(', ') || 'Aucun rôle';

        // --- Construction de l'Embed ---
        const embed = new EmbedBuilder()
            .setTitle(`${hypesquadEmoji}Infos de ${targetUser.tag}`)
            .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
            .setColor('#0099ff')
            .addFields(
                { name: '🆔 ID', value: `\`${targetUser.id}\``, inline: true },
                { name: '📅 Compte créé', value: `<t:${Math.floor(targetUser.createdTimestamp / 1000)}:R>`, inline: true },
                { name: '📥 Arrivée ici', value: `<t:${Math.floor(targetMember.joinedTimestamp / 1000)}:R>`, inline: true },
                { 
                    name: '<:FakeNitroEmoji:1519087800434167838> Abonnement Nitro', 
                    value: (targetUser.accentColor || targetUser.banner) ? `✅ Oui` : `✖️ Non`, 
                    inline: true 
                },
                { 
                    name: '<:Boost:1519270352658628698> Boosteur', 
                    value: targetMember.premiumSince ? `✅ Oui` : `✖️ Non`, 
                    inline: true 
                },
                { name: '🎭 Rôles', value: roles, inline: false }
            )
            .setTimestamp()
            .setFooter({ text: `Demandé par ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() });

        await interaction.editReply({ embeds: [embed] });
    },
};