// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';
import {getConfig} from 'mattermost-redux/selectors/entities/general';
import {getCurrentTeam, getTeam} from 'mattermost-redux/selectors/entities/teams';

// getCallLink returns the link that opens the channel and joins its call, built like `/call link`. It names the
// channel by ID, never the other user in a DM. DMs and GMs belong to no team, so like `/call link` they go through
// the current team. Opening the link switches to that team, so it joins for anyone who is a member of it. It throws
// when no team resolves, which core's Start call menu reports as a failed copy.
export const getCallLink = (state: GlobalState, channel: Channel): string => {
    const team = (channel.team_id && getTeam(state, channel.team_id)) || getCurrentTeam(state);
    if (!team?.name) {
        throw new Error(`no team to link channel ${channel.id} through`);
    }
    const siteURL = (getConfig(state).SiteURL || `${window.location.origin}${window.basename || ''}`).replace(/\/+$/, '');
    return `${siteURL}/${team.name}/channels/${channel.id}?join_call=true`;
};
