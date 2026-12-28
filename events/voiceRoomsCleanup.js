const { table, removeIfEmpty } = require('../utils/voiceRooms');

// Supprime au démarrage les salons vidés pendant que le bot était éteint
module.exports = {
  name: 'ready',
  once: true,
  async execute(client) {
    const { data, error } = await table(client).select('channel_id');
    if (error) return console.error('[Vocaux] Nettoyage :', error.message);
    for (const { channel_id } of data) {
      try {
        const channel = await client.channels.fetch(channel_id).catch(err => {
          if (err.code === 10003) return null; // salon déjà supprimé
          throw err;
        });
        await removeIfEmpty(client, channel, channel_id);
      } catch (err) { console.error('[Vocaux] Nettoyage :', err.message); }
    }
  },
};
