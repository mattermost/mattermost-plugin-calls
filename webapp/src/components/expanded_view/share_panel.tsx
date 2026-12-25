// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {GlobalState} from '@mattermost/types/store';
import {getUser} from 'mattermost-redux/selectors/entities/users';
import {m} from 'motion/react';
import React, {useId} from 'react';
import {useIntl} from 'react-intl';
import {useSelector} from 'react-redux';
import type {ScreenSharingSession} from 'src/clients/call/types';
import ScreenSharePlayer from 'src/components/screen_share_player';
import {getUserDisplayName} from 'src/utils';

import type {StageRect} from './stage_motion';
import {useRectMotion} from './use_rect_motion';

type Props = {
    share: ScreenSharingSession;
    rect: StageRect | null;
    layoutKey: string;
};

// The shared screen on the call stage. Its styles live with the stage it sits in (.DMVideoStage).
export default function SharePanel({share, rect, layoutKey}: Props) {
    const {formatMessage} = useIntl();
    const labelID = useId();
    const presenter = useSelector((state: GlobalState) => getUser(state, share.userID));
    const {x, y, width, height} = useRectMotion(rect, layoutKey);

    let presentingText = formatMessage({defaultMessage: 'You are presenting'});
    if (!share.isLocal) {
        presentingText = formatMessage({defaultMessage: '{name} is presenting'}, {name: getUserDisplayName(presenter)});
    }

    return (
        <m.div
            className='DMVideoStage__share'
            style={rect ? {x, y, width, height} : undefined}
            role='region'
            aria-labelledby={labelID}
            data-testid='calls-dm-video-stage-share'
        >
            <ScreenSharePlayer
                track={share.track}
                className='DMVideoStage__screen'
                autoPlay={true}
                muted={true}
            />
            <span
                id={labelID}
                className='DMVideoStage__presenting'
                data-testid='calls-dm-video-stage-presenting'
            >
                {presentingText}
            </span>
        </m.div>
    );
}
