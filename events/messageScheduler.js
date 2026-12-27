const TICK_MS = 30_000;
const MAX_LATE_MS = 24 * 3_600_000; // au-delà, un message en retard est abandonné
let running = false;

async function tick(client) {
  if (running) return;
  running = true;
  const table = () => client.db.from('scheduled_messages');
  try {
    // Envois interrompus (arrêt du bot) : pas de renvoi, pour éviter un doublon
    await table().update({ status: 'failed', error: 'Envoi interrompu, à vérifier' })
      .eq('status', 'sending').lt('claimed_at', new Date(Date.now() - 5 * 60_000).toISOString());

    const { data: due, error } = await table().select('id')
      .eq('status', 'pending').lte('send_at', new Date().toISOString())
      .order('send_at').limit(20);
    if (error) throw new Error(error.message);

    for (const { id } of due) {
      // Réservation atomique : une seule instance peut envoyer le message
      const { data: m } = await table().update({ status: 'sending', claimed_at: new Date().toISOString() })
        .eq('id', id).eq('status', 'pending').select().maybeSingle();
      if (!m) continue;

      try {
        if (Date.now() - new Date(m.send_at).getTime() > MAX_LATE_MS) throw new Error('Plus de 24 h de retard');
        const channel = await client.channels.fetch(m.channel_id);
        await channel.send({
          content: m.content ?? undefined,
          embeds: m.embed ? [m.embed] : [],
          allowedMentions: m.allowed_mentions ?? { parse: [] },
        });
        await table().update({ status: 'sent' }).eq('id', id);
      } catch (err) {
        console.error(`[Message programmé #${id}]`, err.message);
        await table().update({ status: 'failed', error: err.message }).eq('id', id);
      }
    }
  } catch (err) {
    console.error('[Messages programmés] Planificateur :', err.message);
  } finally {
    running = false;
  }
}

module.exports = {
  name: 'ready',
  once: true,
  execute(client) {
    tick(client);
    setInterval(() => tick(client), TICK_MS);
  },
};
