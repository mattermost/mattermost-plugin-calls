// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';
import {getConfig} from 'mattermost-redux/selectors/entities/general';
import {getCurrentTeam, getTeam} from 'mattermost-redux/selectors/entities/teams';
import {channelIDForCurrentCall, clientConnecting, clientConnectingChannelID} from 'src/selectors';

// What the Calls plugin tells core's Start call menu through registerCallButtonAction. Core runs the selectors on
// every store update, so they stay cheap and return booleans.

// isInCall is true while this client is connecting to, waiting for an answer in, or connected to a call in the
// channel. It looks only at this client's own connection, so a call the user joined from another device doesn't count.
export const isInCall = (state: GlobalState, channelId: string): boolean => {
    return channelIDForCurrentCall(state) === channelId;
};

// isConnecting is true while this client is starting or joining a call in the channel and hasn't connected yet.
export const isConnecting = (state: GlobalState, channelId: string): boolean => {
    return clientConnecting(state) && clientConnectingChannelID(state) === channelId;
};

// getCallLink returns the link that opens the channel and joins its call, in the same shape as `/call link`. It names
// the channel by ID, never the other user in a DM, so it means the same thing to everyone who opens it. DMs and GMs
// belong to no team, so they go through the current team.
export const getCallLink = (state: GlobalState, channel: Channel): string => {
    const team = (channel.team_id && getTeam(state, channel.team_id)) || getCurrentTeam(state);
    const siteURL = (getConfig(state).SiteURL || `${window.location.origin}${window.basename || ''}`).replace(/\/+$/, '');
    return `${siteURL}/${team?.name}/channels/${channel.id}?join_call=true`;
};
