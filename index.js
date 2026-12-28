const { Client, GatewayIntentBits, Partials, Collection, EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { REST }         = require('@discordjs/rest');
const { Routes }       = require('discord-api-types/v10');
const { createClient } = require('@supabase/supabase-js');
const fs               = require('fs');
const https            = require('https');
require('dotenv').config({ path: './login.env' });

// ─── Supabase ────────────────────────────────────────────────────────────────
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
);

// ———— EXPRESS
const express = require('express');
const app = express();
// ✨ CORRECTION : process.env.PORT (point manquant)
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
    res.send("Le bot AYRIA est ligne !");
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Serveur activé sur le port ${PORT}`);
});

// ─── Modules internes ─────────────────────────────────────────────────────────
const {
  LOG_TYPES,
  sendLog,
  buildSanctionEmbed,
  buildMessageDeleteEmbed,
  buildMessageEditEmbed,
  buildMemberJoinEmbed,
  buildMemberLeaveEmbed,
  buildRoleUpdateEmbed,
} = require('./events/logManager');

const { handleMessage } = require('./events/xpManager');
const { handleCounting } = require('./events/countingManager');
const inviteTracker = require('./utils/inviteTracker');

// ─── Client Discord ───────────────────────────────────────────────────────────
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildInvites, // 📨 suivi des invitations
    GatewayIntentBits.DirectMessages, // 📩 tickets par MP
    GatewayIntentBits.GuildVoiceStates, // 🎙️ salons vocaux
  ],
  partials: [Partials.Channel, Partials.Message], // 📩 requis pour recevoir les MP (salons DM non mis en cache)
});

client.commands = new Collection();
client.db       = supabase;
client.raidmode = false; // 🚨 Initialisation de la variable globale pour le /raidmode

// 🛡️ CRITIQUE : sans ce listener, tout 'error' émis par le Client (REST, gateway,
// timeouts d'interaction, etc.) fait planter tout le process Node (comportement
// par défaut d'un EventEmitter sans listener sur 'error').
client.on('error', (err) => {
  console.error('[Client Discord] Erreur :', err);
});

client.on('shardError', (err) => {
  console.error('[Client Discord] Erreur de shard :', err);
});

// ─── Chargement des commandes ─────────────────────────────────────────────────
const loadCommands = () => {
  const commandFiles = fs.readdirSync('./commands').filter(f => f.endsWith('.js'));
  for (const file of commandFiles) {
    const command = require(`./commands/${file}`);
    if (command?.data?.name) {
      client.commands.set(command.data.name, command);
      console.log(`✅ Commande chargée : ${command.data.name}`);
    } else {
      console.error(`❌ Fichier invalide : ${file}`);
    }
  }
};

// ─── Enregistrement des slash commands (global) ────────────────
const registerSlashCommands = async () => {
  const rest     = new REST({ version: '10' }).setToken(process.env.TOKEN);
  const commands = Array.from(client.commands.values()).map(c => c.data.toJSON());
  try {
    await rest.put(
      Routes.applicationCommands(process.env.CLIENT_ID),
      { body: commands }
    );
    console.log('✅ Commandes slash globales enregistrées.');
  } catch (err) {
    console.error('❌ Erreur enregistrement commandes :', err);
  }
};

// ─── Chargement automatique des Événements (Handler) ─────────────────────────
const eventFiles = fs.readdirSync('./events').filter(file => file.endsWith('.js'));
for (const file of eventFiles) {
  if (file === 'logManager.js' || file === 'xpManager.js') continue;
  
  try {
    const event = require(`./events/${file}`);
    if (event.name && typeof event.execute === 'function') {
      if (event.once) {
        client.once(event.name, (...args) => {
          Promise.resolve(event.execute(...args, client)).catch(err => {
            console.error(`💥 Erreur non interceptée dans l'event '${event.name}' (${file}) :`, err);
          });
        });
      } else {
        client.on(event.name, (...args) => {
          Promise.resolve(event.execute(...args, client)).catch(err => {
            console.error(`💥 Erreur non interceptée dans l'event '${event.name}' (${file}) :`, err);
          });
        });
      }
      console.log(`📂 Événement chargé : ${event.name}`);
    }
  } catch (err) {
    console.warn(`⚠️ Impossible de charger le fichier d'événement ${file} :`, err.message);
  }
}

// ─── Helper : config du serveur ───────────────────────────────────────────────
async function getGuildConfig(guildId) {
  const { data } = await supabase
    .from('guild_config')
    .select('*')
    .eq('guild_id', guildId)
    .single();
  return data ?? null;
}

// ─── Ready ────────────────────────────────────────────────────────────────────
client.once('ready', () => {
  console.log(`✅ Connecté en tant que ${client.user.tag}`);
  loadCommands();
  registerSlashCommands();
  inviteTracker.init(client).catch(err => console.error('[Invites] Initialisation :', err.message));
  client.user.setPresence({
    activities: [{ name: 'Mon créateur @yumiko0001', type: 3 }],
    status: 'online',
  });

  // ✨ NOUVEAU : Job périodique pour les tempbans (toutes les 60 secondes)
  // Prérequis : colonne `expires_at TIMESTAMPTZ` dans la table `sanctions`
  setInterval(async () => {
    const now = new Date().toISOString();

    const { data: expiredBans, error } = await supabase
      .from('sanctions')
      .select('*')
      .eq('type', 'ban')
      .lte('expires_at', now)
      .not('expires_at', 'is', null);

    if (error) {
      console.error('[Tempban Job] Erreur Supabase :', error.message);
      return;
    }

    for (const ban of expiredBans ?? []) {
      const guild = client.guilds.cache.get(ban.guild_id);
      if (!guild) continue;

      try {
        // Vérifier que l'utilisateur est bien encore banni avant d'unban
        const banEntry = await guild.bans.fetch(ban.user_id).catch(() => null);
        if (!banEntry) {
          // Déjà unban manuellement → on nettoie juste l'expires_at
          await supabase
            .from('sanctions')
            .update({ expires_at: null })
            .eq('id', ban.id);
          continue;
        }

        await guild.members.unban(ban.user_id, 'Expiration automatique du tempban');

        const { buildSanctionEmbed, sendLog, LOG_TYPES } = require('./events/logManager');

        const { data: insertedSanction } = await supabase.from('sanctions').insert({
          user_id:      ban.user_id,
          guild_id:     ban.guild_id,
          type:         'unban',
          raison:       'Expiration automatique',
          date:         now,
          moderator_id: null,
        }).select().single();

        // Marquer le ban comme traité
        await supabase
          .from('sanctions')
          .update({ expires_at: null })
          .eq('id', ban.id);

        const user = await client.users.fetch(ban.user_id).catch(() => null);
        if (user) {
          const logEmbed = buildSanctionEmbed('unban', user, null, 'Expiration automatique', { caseId: insertedSanction?.id });
          await sendLog(guild, LOG_TYPES.SANCTION, logEmbed);
          console.log(`[Tempban Job] ${user.tag} débanni automatiquement.`);
        }
      } catch (err) {
        console.error(`[Tempban Job] Erreur pour user ${ban.user_id} :`, err.message);
      }
    }
  }, 60_000);
});

// ─── Messages : cooldown + XP ─────────────────────────────────────────────────
client.on('messageCreate', async message => {
  if (message.author.bot) return;
  if (!message.guild) return;

  // ── Counting ────────────────────────────────────────────────────────────────
  await handleCounting(message, supabase);
  if (message.author.bot) return; // handleCounting peut supprimer le msg, on re-vérifie

  const channelId = message.channel.id;
  const userId    = message.author.id;

  // ── Anti-Liens d'invitation (Anti-Pub) ──────────────────────────────────────
  if (message.content) {
    const inviteRegex = /(https?:\/\/)?(www\.)?(discord\.(gg|io|me|li)|discord\.com\/invite)\/[a-zA-Z0-9\-]+/gi;
    
    if (inviteRegex.test(message.content)) {
      // 🛡️ Exception : On ignore le staff (permissions de gérer les messages)
      if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        
        // 1. Suppression du message contenant la pub
        await message.delete().catch(() => {});

        const date = new Date().toISOString();
        const raison = "Envoi de lien d'invitation Discord externe (Anti-Pub)";

        // 2. Expulsion effective du membre (le type 'kick' doit correspondre à une vraie action)
        const member = message.member;
        const canKick = member.kickable && !member.permissions.has(PermissionFlagsBits.ManageMessages);

        if (canKick) {
          try { await message.author.send(`⚠️ Vous avez été expulsé de **${message.guild.name}** pour : ${raison}`); }
          catch { /* DMs fermés, on ignore */ }

          try {
            await member.kick(raison);
          } catch (kickError) {
            console.error('[Anti-Pub] Impossible d\'expulser le membre :', kickError.message);
          }
        } else {
          console.warn(`[Anti-Pub] Impossible d'expulser ${message.author.tag} (permissions/hiérarchie insuffisantes).`);
        }

        // 3. Insertion automatique du Kick dans Supabase
        const { data: insertedSanction, error: dbError } = await supabase
          .from('sanctions')
          .insert({
            user_id:      userId,
            guild_id:     message.guild.id,
            type:         'kick',
            raison:       raison,
            date:         date,
            moderator_id: null,
          })
          .select()
          .single();

        if (dbError) console.error('[Anti-Pub] Erreur insertion Supabase :', dbError.message);

        // 4. Envoi du log via ton logManager
        const logEmbed = buildSanctionEmbed('kick', message.author, null, raison, { caseId: insertedSanction?.id });
        await sendLog(message.guild, LOG_TYPES.SANCTION, logEmbed);

        // 5. Message d'avertissement temporaire dans le salon
        const warnMsg = await message.channel.send(`⚠️ ${message.author}, les invitations Discord externes sont strictement interdites. Le membre a été **expulsé** du serveur.`).catch(() => null);
        
        if (warnMsg) {
          setTimeout(() => warnMsg.delete().catch(() => {}), 6000);
        }
        
        return;
      }
    }
  }

  // ── Cooldown ───────────────────────────────────────────────────────────────
  const { data: cooldownConfig, error: cooldownErr } = await supabase
    .from('message_cooldowns')
    .select('last_message_timestamp')
    .eq('user_id', 'cooldown_config')
    .eq('channel_id', channelId)
    .single();

  if (!cooldownErr && cooldownConfig) {
    const cooldownMs = cooldownConfig.last_message_timestamp;

    const { data: userRow } = await supabase
      .from('message_cooldowns')
      .select('last_message_timestamp')
      .eq('user_id', userId)
      .eq('channel_id', channelId)
      .single();

    const now         = Date.now();
    const lastMsgTime = userRow?.last_message_timestamp ?? 0;

    if (now - lastMsgTime < cooldownMs) {
      message.delete().catch(() => {});
      message.author
        .send(`⏳ Veuillez attendre **${cooldownMs / 1000}** secondes avant de poster à nouveau dans **${message.channel.name}**.`)
        .catch(() => {});
    } else {
      await supabase
        .from('message_cooldowns')
        .upsert(
          { user_id: userId, channel_id: channelId, last_message_timestamp: now },
          { onConflict: 'user_id,channel_id' }
        );
    }
  }

  // ── XP ─────────────────────────────────────────────────────────────────────
  try {
    const xpResult = await handleMessage(message);

    if (xpResult?.leveledUp) {
      const lvlMsg = xpResult.rewardRole
        ? `🎉 GG ${message.author} ! Tu passes au niveau **${xpResult.newLevel}** et reçois le rôle <@&${xpResult.rewardRole}> !`
        : `🎉 GG ${message.author} ! Tu passes au niveau **${xpResult.newLevel}** !`;

      const config      = await getGuildConfig(message.guild.id);
      const lvlChannel  = config?.levelup_channel_id
        ? message.guild.channels.cache.get(config.levelup_channel_id) ?? message.channel
        : message.channel;

      const sent = await lvlChannel.send(lvlMsg).catch(() => null);
      if (sent) setTimeout(() => sent.delete().catch(() => {}), 10_000);
    }
  } catch (err) {
    console.error('[XP] Erreur handleMessage :', err.message);
  }
});

// ─── Messages supprimés ───────────────────────────────────────────────────────
client.on('messageDelete', async message => {
  if (!message.guild) return;
  if (message.author?.bot) return;
  if (!message.content && message.attachments.size === 0) return;

  // Ignore le salon de counting
  const { data: counting } = await supabase
    .from('counting')
    .select('channel_id')
    .eq('guild_id', message.guild.id)
    .single();
  if (counting?.channel_id === message.channel.id) return;

  const embed = buildMessageDeleteEmbed(message);
  await sendLog(message.guild, LOG_TYPES.MESSAGE_DEL, embed);
});

// ─── Messages modifiés ────────────────────────────────────────────────────────
client.on('messageUpdate', async (oldMessage, newMessage) => {
  if (!newMessage.guild) return;
  if (newMessage.author?.bot) return;
  if (oldMessage.content === newMessage.content) return;

  // Ignore le salon de counting
  const { data: counting } = await supabase
    .from('counting')
    .select('channel_id')
    .eq('guild_id', newMessage.guild.id)
    .single();
  if (counting?.channel_id === newMessage.channel.id) return;

  const embed = buildMessageEditEmbed(oldMessage, newMessage);
  await sendLog(newMessage.guild, LOG_TYPES.MESSAGE_EDI, embed);
});

// ─── Arrivée / départ de membres ─────────────────────────────────────────────
client.on('inviteCreate', inviteTracker.onInviteCreate);
client.on('inviteDelete', inviteTracker.onInviteDelete);
client.on('guildCreate', guild => inviteTracker.primeGuild(guild));

client.on('guildMemberAdd', async member => {
  // Lancé sans attendre pour ne pas retarder le raidmode
  const tracking = inviteTracker.trackJoin(member).catch(() => null);

  if (client.raidmode) {
    try {
      const dmEmbed = new EmbedBuilder()
        .setTitle('⚠️ Accès temporairement refusé')
        .setDescription(`Bonjour, le serveur **${member.guild.name}** est actuellement verrouillé pour des raisons de sécurité (Attaque ou maintenance).\n\nTous les nouveaux accès sont rejetés pour le moment. Veuillez réessayer plus tard.`)
        .setColor('#ff3333')
        .setTimestamp();

      await member.send({ embeds: [dmEmbed] }).catch(() => {
        console.log(`[Raidmode] Impossible d'envoyer un MP de kick à ${member.user.tag} (DMs fermés)`);
      });

      await member.kick('Protocole Raidmode : Expulsion automatique des nouveaux arrivants');
      console.log(`[Raidmode] Utilisateur expulsé automatiquement : ${member.user.tag} (${member.id})`);
      return;
    } catch (err) {
      console.error(`[Raidmode] Échec du kick automatique pour ${member.user.tag} :`, err);
    }
  }

  const embed = buildMemberJoinEmbed(member);
  const invite = await tracking;
  if (invite) {
    embed.addFields({
      name: 'Invité par',
      value: invite.inviterId ? `<@${invite.inviterId}> (\`${invite.code}\`)`
        : invite.source === 'vanity' ? 'Lien personnalisé' : 'Inconnu',
      inline: true,
    });
  }
  await sendLog(member.guild, LOG_TYPES.MEMBER, embed);
});

client.on('guildMemberRemove', async member => {
  inviteTracker.trackLeave(member).catch(() => {});
  const embed = buildMemberLeaveEmbed(member);
  await sendLog(member.guild, LOG_TYPES.MEMBER, embed);
});

client.on('guildMemberUpdate', async (oldMember, newMember) => {

  // ─── Message de remerciement pour les boosts ─────────────────────────────
  // ✨ CORRECTION : On vérifie que c'est un nouveau boost (pas juste un renouvellement)
  if (!oldMember.premiumSince && newMember.premiumSince) {
    const guild = newMember.guild;
    const thankYouChannelId = '1519466409338470571';
    const channel = guild.channels.cache.get(thankYouChannelId);

    if (channel) {
      const boostEmbed = new EmbedBuilder()
        .setTitle('✨ Nouveau Boost ! ✨')
        .setDescription(
          `Un immense merci à ${newMember} pour avoir boosté le serveur ! 💖\n` +
          `Le serveur est désormais au niveau **${guild.premiumTier}** avec **${guild.premiumSubscriptionCount}** boost${guild.premiumSubscriptionCount > 1 ? 's' : ''} !`
        )
        .setColor('#ff73fa')
        .setThumbnail(newMember.user.displayAvatarURL({ dynamic: true }))
        .setFooter({ text: `Merci pour ton soutien, ${newMember.user.username} ! 🌸` })
        .setTimestamp();

      // ✨ CORRECTION : Plus de `content` redondant avec la mention déjà dans l'embed
      await channel.send({ embeds: [boostEmbed] }).catch(err => {
        console.error(`[Boost] Impossible d'envoyer le message dans le salon :`, err.message);
      });
    }
  }

  // ─── Expiration timeout automatique ──────────────────────────────────────
  if (oldMember.isCommunicationDisabled() && !newMember.isCommunicationDisabled()) {
    const user  = newMember.user;
    const guild = newMember.guild;
    const date  = new Date().toISOString();

    let isManualUnmute = false;
    try {
      await new Promise(r => setTimeout(r, 1000));
      const auditLogs = await guild.fetchAuditLogs({ type: 24, limit: 1 });
      const entry = auditLogs.entries.first();

      if (entry && entry.target.id === user.id) {
        const change = entry.changes.find(c => c.key === 'communication_disabled_until');
        const exactTime = Date.now() - entry.createdTimestamp;
        
        if (change && exactTime < 6000) {
          isManualUnmute = true; 
        }
      }
    } catch (err) {
      console.error("Impossible d'accéder aux audit logs pour filtrer l'unmute :", err.message);
    }

    if (isManualUnmute) return;

    const dmEmbed = new EmbedBuilder()
      .setTitle('🔊 Timeout Expiré')
      .setColor('#00ff00')
      .addFields(
        { name: 'Serveur', value: guild.name,               inline: true },
        { name: 'Raison',  value: 'Expiration automatique', inline: true },
        { name: 'Date',    value: date,                      inline: true }
      )
      .setTimestamp();

    try { await user.send({ embeds: [dmEmbed] }); }
    catch { console.error(`Impossible d'envoyer un DM d'expiration à ${user.tag}`); }

    const { data: insertedSanction, error } = await supabase
      .from('sanctions')
      .insert({
        user_id:      user.id,
        guild_id:     guild.id,
        type:         'unmute',
        raison:       'Expiration automatique',
        date,
        moderator_id: null,
      })
      .select()
      .single();

    if (error) console.error('Supabase (unmute auto) :', error.message);

    const logEmbed = buildSanctionEmbed('unmute', user, null, 'Expiration automatique', { caseId: insertedSanction?.id });
    await sendLog(guild, LOG_TYPES.SANCTION, logEmbed);
  }

  // ── Modification de rôles ─────────────────────────────────────────────────
  const oldRoles = oldMember.roles.cache;
  const newRoles = newMember.roles.cache;

  const addedRoles   = newRoles.filter(r => !oldRoles.has(r.id)).map(r => r);
  const removedRoles = oldRoles.filter(r => !newRoles.has(r.id)).map(r => r);

  if (addedRoles.length === 0 && removedRoles.length === 0) return;

  let executor = null;
  try {
    await new Promise(r => setTimeout(r, 1000));
    const logs  = await newMember.guild.fetchAuditLogs({ type: 25, limit: 1 });
    const entry = logs.entries.first();
    if (entry && entry.target.id === newMember.id && Date.now() - entry.createdTimestamp < 5000) {
      executor = entry.executor;
    }
  } catch { /* audit log inaccessible */ }

  const roleEmbed = buildRoleUpdateEmbed(newMember, addedRoles, removedRoles, executor);
  await sendLog(newMember.guild, LOG_TYPES.ROLE_UPDATE, roleEmbed);
});

// ─── Erreurs non capturées ────────────────────────────────────────────────────
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

// ─── Auto-ping (optionnel) ────────────────────────────────────────────────────
// Sur Render, RENDER_EXTERNAL_URL est normalement fournie pour un Web Service
// (à vérifier dans l'onglet Environment). Sans URL, l'auto-ping est simplement désactivé.
function startAutoPing(url, everyMs = 10 * 60 * 1000) {
  const lib = url.startsWith('http://') ? require('http') : https;
  return setInterval(() => {
    const req = lib.get(url, res => {
      console.log(`[Auto-Ping] Statut reçu : ${res.statusCode}`);
      res.resume();
    });
    req.on('error', err => console.error(`[Auto-Ping] Erreur : ${err.message}`));
    req.setTimeout(15_000, () => req.destroy(new Error('délai dépassé')));
  }, everyMs);
}

const RENDER_URL = process.env.RENDER_EXTERNAL_URL || process.env.RENDER_URL;
if (RENDER_URL) startAutoPing(RENDER_URL);
else console.log('[Auto-Ping] Désactivé (aucune URL configurée).');

// ─── Connexion à Discord (avec diagnostic) ────────────────────────────────────
console.log(`[Boot] discord.js ${require('discord.js').version} · Node ${process.version}`);
client.rest.on('rateLimited', info => console.warn('[REST] Rate limit :', info.method, info.route, `${info.timeToReset} ms`));

client.login(process.env.TOKEN).catch(err => {
  console.error('[Login] Échec de connexion à Discord :', err.message);
});

setTimeout(() => {
  if (!client.isReady()) console.error('[Login] Toujours pas connecté après 60 s.');
}, 60_000);