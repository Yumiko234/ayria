const { PermissionFlagsBits } = require('discord.js');

/** Ce que le bot peut notifier, selon les droits de l'auteur dans le salon. */
function mentionsFor(member, channel, text = '') {
  if (member.permissionsIn(channel).has(PermissionFlagsBits.MentionEveryone)) {
    return { parse: ['everyone', 'roles', 'users'] };
  }
  const roles = [...new Set([...text.matchAll(/<@&(\d+)>/g)].map(m => m[1]))]
    .filter(id => member.guild.roles.cache.get(id)?.mentionable)
    .slice(0, 100);
  return { parse: ['users'], roles };
}

module.exports = { mentionsFor };
