// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import {UserProfile} from '@mattermost/types/users';
import {IDMappedObjects} from '@mattermost/types/utilities';
import {useSelector} from 'react-redux';
import {speakingFeaturedSpeakerForCurrentCall} from 'src/state/featured_speaker/selectors';

// The featured speaker's profile while they are speaking.
export function useSpeakerProfile(sessions: UserSessionState[], profiles: IDMappedObjects<UserProfile>): UserProfile | null {
    const sessionID = useSelector(speakingFeaturedSpeakerForCurrentCall);
    const session = sessions.find((s) => s.session_id === sessionID);
    return (session && profiles[session.user_id]) || null;
}
