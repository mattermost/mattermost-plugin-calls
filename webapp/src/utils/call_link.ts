// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';
import {getConfig} from 'mattermost-redux/selectors/entities/general';
import {getCurrentTeam, getTeam} from 'mattermost-redux/selectors/entities/teams';

// getCallLink returns the link that opens the channel and joins its call, in the same shape as `/call link`. It names
// the channel by ID, never the other user in a DM, so it means the same thing to everyone who opens it. DMs and GMs
// belong to no team, so they go through the current team.
export const getCallLink = (state: GlobalState, channel: Channel): string => {
    const team = (channel.team_id && getTeam(state, channel.team_id)) || getCurrentTeam(state);
    const siteURL = (getConfig(state).SiteURL || `${window.location.origin}${window.basename || ''}`).replace(/\/+$/, '');
    return `${siteURL}/${team?.name}/channels/${channel.id}?join_call=true`;
};
