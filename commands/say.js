const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags, EmbedBuilder } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('say')
    .setDescription('Fait envoyer un message par le bot')
    .addStringOption(option =>
      option
        .setName('message')
        .setDescription('Le message que le bot doit envoyer')
        .setRequired(true))
    .addChannelOption(option =>
      option
        .setName('salon')
        .setDescription('Le salon où envoyer le message (optionnel)')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(false)) // 👈 Optionnel
    .addBooleanOption(option =>
      option.setName('embed').setDescription('Envoyer le message sous forme d\'embed'))
    .addStringOption(option =>
      option.setName('titre').setDescription('Titre de l\'embed').setMaxLength(256))
    .addStringOption(option =>
      option.setName('image').setDescription('URL de l\'image de l\'embed'))
    .addStringOption(option =>
      option.setName('couleur').setDescription('Couleur hexa de l\'embed (défaut : #8FA382)').setMaxLength(7))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

  async execute(interaction) {
    const messageText = interaction.options.getString('message');
    // Si aucun salon n'est fourni, on prend le salon actuel
    const targetChannel = interaction.options.getChannel('salon') || interaction.channel;

    // Le bot ne doit pas notifier ce que l'auteur n'a pas le droit de notifier
    const canMentionAll = interaction.memberPermissions && interaction.member
      .permissionsIn(targetChannel).has(PermissionFlagsBits.MentionEveryone);
    const allowedMentions = canMentionAll
      ? { parse: ['everyone', 'roles', 'users'] }
      : {
          parse: ['users'],
          roles: [...new Set([...messageText.matchAll(/<@&(\d+)>/g)].map(m => m[1]))]
            .filter(id => interaction.guild?.roles.cache.get(id)?.mentionable)
            .slice(0, 100),
        };

    let payload = { content: messageText, allowedMentions };

    if (interaction.options.getBoolean('embed')) {
      const title = interaction.options.getString('titre');
      const image = interaction.options.getString('image');
      const color = (interaction.options.getString('couleur') ?? '8FA382').replace('#', '');
      const fail = content => interaction.reply({ content, flags: [MessageFlags.Ephemeral] });

      if (image && !/^https?:\/\/\S+$/i.test(image)) return fail('❌ URL d\'image invalide.');
      if (!/^[0-9a-f]{6}$/i.test(color)) return fail('❌ Couleur invalide (ex. `#8FA382`).');

      const embed = new EmbedBuilder()
        // Les options slash n'acceptent pas les retours à la ligne : taper \n
        .setDescription(messageText.replace(/\\n/g, '\n'))
        .setColor(parseInt(color, 16));
      if (title) embed.setTitle(title);
      if (image) embed.setImage(image);
      payload = { embeds: [embed] };
    }

    try {
      // Envoyer le message dans le salon ciblé
      await targetChannel.send(payload);

      // Répondre de manière éphémère pour confirmer
      await interaction.reply({ 
        content: `✅ Message envoyé avec succès dans <#${targetChannel.id}> !`, 
        flags: [MessageFlags.Ephemeral] 
      });
    } catch (error) {
      console.error('Erreur lors de l\'envoi du message :', error);
      await interaction.reply({ 
        content: '❌ Une erreur est survenue lors de l\'envoi du message (vérifiez mes permissions dans ce salon).', 
        flags: [MessageFlags.Ephemeral] 
      });
    }
  },
};