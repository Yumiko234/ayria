const { HUB_ID, createRoom, removeIfEmpty } = require('../utils/voiceRooms');

module.exports = {
  name: 'voiceStateUpdate',
  async execute(oldState, newState, client) {
    if (oldState.channelId === newState.channelId) return; // mute, caméra, etc.
    if (newState.channelId === HUB_ID && newState.member && !newState.member.user.bot) {
      await createRoom(client, newState.member);
    }
    if (oldState.channelId && oldState.channelId !== HUB_ID) {
      await removeIfEmpty(client, oldState.channel, oldState.channelId);
    }
  },
};
