'use strict';

/**
 * Suivi des invitations.
 * Discord n'indique pas quel lien un membre a utilisÃ© : on le dÃ©duit en comparant
 * le compteur d'utilisations de chaque invitation avant et aprÃ¨s l'arrivÃ©e.
 * PrÃ©requis : permission Â« GÃ©rer le serveur Â», intent GuildInvites, table invite_joins.
 */

const TABLE = 'invite_joins';
const DELETED_TTL_MS = 10_000;
const PAGE = 1000; // limite par requÃªte Supabase

const cache   = new Map(); // guildId -> Map(code -> { uses, maxUses, inviterId })
const deleted = new Map(); // guildId -> Map(code -> { uses, maxUses, inviterId, at })
const vanity  = new Map(); // guildId -> uses
const queues  = new Map(); // guildId -> Promise

/** Traite les arrivÃ©es et dÃ©parts d'un serveur un par un, dans l'ordre. */
function enqueue(guildId, task) {
  const run = (queues.get(guildId) ?? Promise.resolve()).then(task);
  queues.set(guildId, run.catch(err => console.error('[Invites]', err.message)));
  return run;
}

const snapshot = invite => ({
  uses:      invite.uses ?? 0,
  maxUses:   invite.maxUses ?? 0,
  inviterId: invite.inviterId ?? null,
});

async function fetchInvites(guild) {
  const invites = await guild.invites.fetch({ cache: false });
  return new Map(invites.map(i => [i.code, snapshot(i)]));
}

async function fetchVanityUses(guild) {
  if (!guild.vanityURLCode) return null;
  const data = await guild.fetchVanityData().catch(() => null);
  return data?.uses ?? null;
}

async function primeGuild(guild) {
  try {
    cache.set(guild.id, await fetchInvites(guild));
    const uses = await fetchVanityUses(guild);
    if (uses !== null) vanity.set(guild.id, uses);
  } catch (err) {
    console.warn(`[Invites] ${guild.name} : invitations illisibles (permission Â« GÃ©rer le serveur Â» ?) : ${err.message}`);
  }
}

/** Au dÃ©marrage : clÃ´t les lignes des membres partis pendant que le bot Ã©tait hors ligne. */
async function reconcile(guild, db) {
  const members = await guild.members.fetch(); // met aussi en cache, requis pour guildMemberRemove
  const rows = await fetchRows(db, guild.id, q => q.is('left_at', null));
  const gone = rows.filter(r => !members.has(r.user_id)).map(r => r.id);
  for (let i = 0; i < gone.length; i += 200) {
    const { error } = await db.from(TABLE)
      .update({ left_at: new Date().toISOString() })
      .in('id', gone.slice(i, i + 200));
    if (error) throw new Error(error.message);
  }
}

async function init(client) {
  for (const guild of client.guilds.cache.values()) {
    await enqueue(guild.id, async () => {
      await primeGuild(guild);
      await reconcile(guild, client.db);
    }).catch(() => {});
  }
}

function onInviteCreate(invite) {
  if (!invite.guild) return;
  cache.get(invite.guild.id)?.set(invite.code, snapshot(invite));
}

/** On garde briÃ¨vement l'invitation supprimÃ©e : une invitation Ã©puisÃ©e disparaÃ®t Ã  l'arrivÃ©e du membre. */
function onInviteDelete(invite) {
  if (!invite.guild) return;
  const known = cache.get(invite.guild.id)?.get(invite.code);
  if (!known) return;
  if (!deleted.has(invite.guild.id)) deleted.set(invite.guild.id, new Map());
  deleted.get(invite.guild.id).set(invite.code, { ...known, at: Date.now() });
  cache.get(invite.guild.id).delete(invite.code);
}

/** DÃ©duit l'invitation utilisÃ©e et met le cache Ã  jour. */
async function resolveInvite(guild) {
  const unknown = { source: 'unknown', code: null, inviterId: null };
  const before = cache.get(guild.id);
  let after;
  try {
    after = await fetchInvites(guild);
  } catch {
    return unknown;
  }
  const vanityUses = await fetchVanityUses(guild);
  if (!before) {
    cache.set(guild.id, after);
    return unknown;
  }

  const found = [];
  for (const [code, inv] of after) {
    if (inv.uses > (before.get(code)?.uses ?? 0)) found.push({ source: 'invite', code, inviterId: inv.inviterId });
  }

  // Invitations Ã  usage limitÃ© qui viennent d'Ãªtre Ã©puisÃ©es (donc supprimÃ©es par Discord)
  const recent = new Map(deleted.get(guild.id) ?? []);
  for (const [code, inv] of before) {
    if (!after.has(code)) recent.set(code, { ...inv, at: Date.now() });
  }
  for (const [code, inv] of recent) {
    if (Date.now() - inv.at < DELETED_TTL_MS && inv.maxUses > 0 && inv.uses === inv.maxUses - 1) {
      found.push({ source: 'invite', code, inviterId: inv.inviterId });
    }
  }

  const oldVanity = vanity.get(guild.id);
  if (vanityUses !== null && oldVanity !== undefined && vanityUses > oldVanity) {
    found.push({ source: 'vanity', code: guild.vanityURLCode, inviterId: null });
  }

  const match = found.length === 1 ? found[0] : unknown; // ambigu : on n'attribue pas au hasard

  // Si une seule invitation a augmentÃ© de 2+ (arrivÃ©es simultanÃ©es), on ne consomme qu'une utilisation.
  if (match.source === 'invite' && after.has(match.code)) {
    after.set(match.code, { ...after.get(match.code), uses: (before.get(match.code)?.uses ?? 0) + 1 });
  }
  cache.set(guild.id, after);
  deleted.get(guild.id)?.delete(match.code);
  if (vanityUses !== null) {
    vanity.set(guild.id, match.source === 'vanity' ? oldVanity + 1 : vanityUses);
  }
  return match;
}

function trackJoin(member) {
  return enqueue(member.guild.id, async () => {
    if (member.user.bot) return null; // les bots n'arrivent pas par invitation
    const match = await resolveInvite(member.guild);
    const db = member.client.db;

    await closeOpenRows(db, member.guild.id, member.id); // dÃ©part Ã©ventuellement manquÃ©
    const { error } = await db.from(TABLE).insert({
      guild_id:   member.guild.id,
      user_id:    member.id,
      inviter_id: match.inviterId,
      code:       match.code,
      source:     match.source,
    });
    if (error) console.error('[Invites] Enregistrement impossible :', error.message);
    return match;
  });
}

function trackLeave(member) {
  return enqueue(member.guild.id, () => closeOpenRows(member.client.db, member.guild.id, member.id));
}

async function closeOpenRows(db, guildId, userId) {
  const { error } = await db.from(TABLE)
    .update({ left_at: new Date().toISOString() })
    .eq('guild_id', guildId)
    .eq('user_id', userId)
    .is('left_at', null);
  if (error) console.error('[Invites] DÃ©part non enregistrÃ© :', error.message);
}

// â”€â”€â”€ Lecture â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

async function fetchRows(db, guildId, filter = q => q) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await filter(db.from(TABLE).select('*').eq('guild_id', guildId))
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

/**
 * Une entrÃ©e par personne invitÃ©e (un retour ne compte pas deux fois).
 * Retourne Map(inviterId -> Map(userId -> derniÃ¨re ligne)).
 */
function groupByInviter(rows) {
  const result = new Map();
  for (const row of rows) {
    if (!row.inviter_id || row.inviter_id === row.user_id) continue; // auto-invitation ignorÃ©e
    if (!result.has(row.inviter_id)) result.set(row.inviter_id, new Map());
    const invited = result.get(row.inviter_id);
    const returns = (invited.get(row.user_id)?.returns ?? -1) + 1;
    invited.set(row.user_id, { ...row, returns });
  }
  return result;
}

function summarize(invited = new Map()) {
  const list = [...invited.values()];
  const present = list.filter(r => !r.left_at).length;
  return {
    total:   list.length,
    present,
    left:    list.length - present,
    returns: list.reduce((n, r) => n + r.returns, 0),
  };
}

module.exports = {
  init, primeGuild, onInviteCreate, onInviteDelete, trackJoin, trackLeave,
  fetchRows, groupByInviter, summarize,
};