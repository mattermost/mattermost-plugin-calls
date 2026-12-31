// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './tile_host_menu.scss';

import {GlobalState} from '@mattermost/types/store';
import {getCurrentUserId} from 'mattermost-redux/selectors/entities/users';
import React from 'react';
import {useIntl} from 'react-intl';
import {useSelector} from 'react-redux';
import DotMenu from 'src/components/dot_menu/dot_menu';
import {StyledDropdownMenu} from 'src/components/expanded_view/styled_components';
import {HostControlsMenu} from 'src/components/host_controls_menu';
import ThreeDots from 'src/components/icons/three_dots';
import {useHostControls} from 'src/components/use_host_controls';
import {screenSharingSessionForCurrentCall} from 'src/state/screen_sharing_ids/selectors';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';

type Props = {
    callID: string;
    callHostID: string;
    sessionID: string;
    isSelf: boolean;
    onRemove: (sessionID: string, userID: string) => void;
    children: React.ReactNode;
};

// Wraps a stage tile with the host's controls for that person, shown on hover.
export default function TileHostMenu({callID, callHostID, sessionID, isSelf, onRemove, children}: Props) {
    const {formatMessage} = useIntl();
    const session = useSelector((state: GlobalState) => sessionsInCurrentCallMap(state)?.[sessionID]);
    const currentUserID = useSelector(getCurrentUserId);
    const sharingSessionID = useSelector(screenSharingSessionForCurrentCall)?.session_id;

    const isHost = Boolean(session) && session?.user_id === callHostID;
    const {hoverOn, hoverOff, onOpenChange, hostControlsAvailable, showHostControls} = useHostControls(isSelf, isHost, currentUserID === callHostID);

    return (
        <div
            className='TileHostMenu'
            onMouseEnter={hostControlsAvailable ? hoverOn : undefined}
            onMouseLeave={hostControlsAvailable ? hoverOff : undefined}
        >
            {children}
            {showHostControls && session &&
                <DotMenu
                    className='TileHostMenu__menu'
                    icon={
                        <ThreeDots
                            className='TileHostMenu__icon'
                            data-testid='three-dots-button'
                        />
                    }
                    dropdownMenu={StyledDropdownMenu}
                    title={formatMessage({defaultMessage: 'Host controls'})}
                    onOpenChange={onOpenChange}
                >
                    <HostControlsMenu
                        callID={callID}
                        userID={session.user_id}
                        sessionID={sessionID}
                        isMuted={!session.unmuted}
                        isSharingScreen={sharingSessionID === sessionID}
                        isHandRaised={session.raised_hand > 0}
                        isHost={isHost}
                        onRemove={() => onRemove(sessionID, session.user_id)}
                    />
                </DotMenu>
            }
        </div>
    );
}
